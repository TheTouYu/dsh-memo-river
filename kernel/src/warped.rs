//! Adapted from lioensky/VCPToolBox 08d0477. See ../UPSTREAM.md.
use crate::memo_vector_pool::{ensure_tag_vectors_loaded, TagVectorPool};
use crate::rivermemo_topology_v3::NativeArtifact;
use crate::warped_geometry::{clairaut_distance, WarpedProfile};
use base64::Engine;
use rusqlite::Connection;
use std::collections::{HashMap, HashSet};
pub(crate) fn norm(row: &[f32]) -> Result<f64, String> {
    let n = row.iter().map(|&v| (v as f64).powi(2)).sum::<f64>().sqrt();
    if row.iter().any(|v| !v.is_finite()) || !n.is_finite() || n <= 1e-12 {
        return Err("WARPED_CHUNK_INVALID_VECTOR".into());
    }
    Ok(n)
}

pub(crate) fn alignment(row: &[f32], mean: &[f64]) -> Result<f64, String> {
    if row.len() != mean.len() {
        return Err("WARPED_CHUNK_DIMENSION".into());
    }
    let n = norm(row)?;
    let mn = mean.iter().map(|v| v * v).sum::<f64>().sqrt();
    Ok(if mn > 1e-12 {
        row.iter()
            .zip(mean)
            .map(|(&v, &m)| v as f64 / n * m / mn)
            .sum::<f64>()
            .abs()
            .clamp(0.0, 1.0)
    } else {
        0.0
    })
}

pub(crate) fn quantile_knots(values: &[f64]) -> Vec<f64> {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    (0..64)
        .map(|i| {
            let position = i as f64 * sorted.len().saturating_sub(1) as f64 / 63.0;
            let lo = position.floor() as usize;
            let hi = position.ceil() as usize;
            sorted[lo] + (sorted[hi] - sorted[lo]) * position.fract()
        })
        .collect()
}

/// Piecewise empirical CDF; tied values share the midpoint.
pub(crate) fn alignment_percentile(value: f64, knots: &[f64]) -> f64 {
    let lo = knots.partition_point(|&v| v < value);
    let hi = knots.partition_point(|&v| v <= value);
    if lo != hi {
        return (lo + hi - 1) as f64 / (2.0 * (knots.len() - 1) as f64);
    }
    if lo == 0 {
        return 0.0;
    }
    if lo == knots.len() {
        return 1.0;
    }
    ((lo - 1) as f64 + (value - knots[lo - 1]) / (knots[lo] - knots[lo - 1]))
        / (knots.len() - 1) as f64
}

pub(crate) fn quantile_radius(value: f64, knots: &[f64]) -> f32 {
    (0.35 + 0.30 * (1.0 - alignment_percentile(value, knots)).powf(1.10)) as f32
}

// Score exact originals in the supplied scope. No graph approximation, no
// second durable index and no migration of the live DSH/Codex database.
const PROFILE: WarpedProfile = WarpedProfile::ThroatSoftening {
    alpha: 0.15,
    phi0: 1.5,
    kappa: 2.0,
};

fn direction(v: &[f32], axis: &[f64]) -> Result<Vec<f32>, String> {
    if v.len() != axis.len() {
        return Err("warped dimension mismatch".into());
    }
    let n = norm(v)?;
    let along = v
        .iter()
        .zip(axis)
        .map(|(&x, &a)| x as f64 / n * a)
        .sum::<f64>();
    let row: Vec<_> = v
        .iter()
        .zip(axis)
        .map(|(&x, &a)| x as f64 / n - 0.7 * along * a)
        .collect();
    let scale = row.iter().map(|x| x * x).sum::<f64>().sqrt();
    if scale <= 1e-12 || !scale.is_finite() {
        return Err("invalid warped direction".into());
    }
    Ok(row.iter().map(|x| (x / scale) as f32).collect())
}

fn unit_axis(mut mean: Vec<f64>) -> Vec<f64> {
    let n = mean.iter().map(|x| x * x).sum::<f64>().sqrt();
    if n > 1e-12 {
        for x in &mut mean {
            *x /= n;
        }
    }
    mean
}
fn distance(a: &[f32], r: f32, b: &[f32], s: f32) -> f64 {
    let cos = a
        .iter()
        .zip(b)
        .map(|(&x, &y)| x as f64 * y as f64)
        .sum::<f64>();
    clairaut_distance(PROFILE, r as f64, s as f64, cos.clamp(-1., 1.))
}

pub fn chunk_scores<'a>(
    rows: impl Iterator<Item = &'a [f32]> + Clone,
    q: &[f32],
) -> Result<Vec<f64>, String> {
    let mut mean = vec![0.; q.len()];
    for row in rows.clone() {
        let n = norm(row)?;
        for (x, &v) in mean.iter_mut().zip(row) {
            *x += v as f64 / n;
        }
    }
    let axis = unit_axis(mean);
    let values = rows
        .clone()
        .map(|r| alignment(r, &axis))
        .collect::<Result<Vec<_>, _>>()?;
    if values.is_empty() {
        return Ok(Vec::new());
    }
    let knots = quantile_knots(&values);
    let rq = quantile_radius(alignment(q, &axis)?, &knots);
    let query = direction(q, &axis)?;
    rows.zip(values)
        .map(|(v, value)| {
            let d = distance(
                &query,
                rq,
                &direction(v, &axis)?,
                quantile_radius(value, &knots),
            );
            Ok(1. / (1. + d))
        })
        .collect()
}

pub struct TagField {
    axis: Vec<f64>,
    rows: Vec<(i64, f32, Vec<f32>)>,
}
impl TagField {
    pub fn load(
        db: &Connection,
        artifact: &NativeArtifact,
        dim: usize,
        pool: &mut TagVectorPool,
    ) -> Result<Option<Self>, String> {
        let mut ranked: Vec<_> = artifact
            .inbound
            .iter()
            .filter(|(id, _)| artifact.node_index.contains_key(id))
            .map(|(&id, &w)| (w.ln_1p(), id))
            .collect();
        ranked.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        if ranked.len() < 2 {
            return Ok(None);
        }
        let mut quantiles = HashMap::new();
        let mut start = 0;
        while start < ranked.len() {
            let mut end = start + 1;
            while end < ranked.len() && ranked[end].0 == ranked[start].0 {
                end += 1;
            }
            let q = (start + end - 1) as f64 / (2. * (ranked.len() - 1) as f64);
            for &(_, id) in &ranked[start..end] {
                quantiles.insert(id, q);
            }
            start = end;
        }
        let raw: String = db
            .query_row(
                "SELECT value FROM kv_store WHERE key='epa_basis_cache'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let cache: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(cache["mean"].as_str().ok_or("missing EPA mean")?)
            .map_err(|e| e.to_string())?;
        if bytes.len() != 4 * dim {
            return Err("invalid EPA mean".into());
        }
        let axis = unit_axis(
            bytes
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes(b.try_into().unwrap()) as f64)
                .collect(),
        );
        let mut stmt=db.prepare("SELECT tag_id,raw_residual_ratio FROM tag_intrinsic_residuals WHERE status='computed' AND artifact_sig=? ORDER BY tag_id").map_err(|e|e.to_string())?;
        let sig = cache["artifactSig"]
            .as_str()
            .ok_or("missing EPA signature")?;
        let radii = stmt
            .query_map([sig], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        let ids: Vec<_> = radii.iter().map(|t| t.0).collect();
        ensure_tag_vectors_loaded(db, pool, &ids, dim)?;
        let mut rows = Vec::new();
        for (id, r) in radii {
            if let (Some(&q), Some(v)) = (quantiles.get(&id), pool.get(&id)) {
                if !(0.0..=1.0).contains(&r) {
                    continue;
                }
                let radius = (0.35 + 0.30 * (0.65 * (1. - q) + 0.35 * r).powf(1.15)) as f32;
                rows.push((id, radius, direction(v, &axis)?));
            }
        }
        Ok((rows.len() >= 2).then_some(Self { axis, rows }))
    }

    pub fn search(
        &self,
        q: &[f32],
        radius: f32,
        k: usize,
        excluded: &HashSet<i64>,
    ) -> Result<Vec<(i64, Option<f32>)>, String> {
        let query = direction(q, &self.axis)?;
        let mut scored: Vec<_> = self
            .rows
            .iter()
            .filter(|t| !excluded.contains(&t.0))
            .map(|(id, r, v)| (distance(&query, radius, v, *r), *id))
            .collect();
        scored.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        Ok(scored
            .into_iter()
            .take(k)
            .map(|(_, id)| (id, None))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tied_radii_and_original_direction() {
        let knots = quantile_knots(&[0.2, 0.2, 0.2]);
        assert!((alignment_percentile(0.2, &knots) - 0.5).abs() < 1e-8);
        let scores = chunk_scores(
            [&[1., 0.][..], &[0., 1.][..], &[-1., 0.][..]].into_iter(),
            &[1., 0.],
        )
        .unwrap();
        assert!(scores[0] > scores[1] && scores[1] > scores[2]);
    }
}
