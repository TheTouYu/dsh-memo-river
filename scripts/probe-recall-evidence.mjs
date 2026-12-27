// In-memory controls independent of provider, workspace, diary IDs and real wall clock.
import assert from 'node:assert/strict'
import { recall } from '../lib/recall.js'
import { measurePairCos } from '../lib/vitals.js'
import { textEvidence, passage, wantsCurrent, evidenceBonus } from '../lib/evidence.js'
import { graphConfig, pipelineConfig, topologyConfig } from '../lib/native.js'

let count = 0
const eq = (seen, expected) => { assert.deepEqual(seen, expected); count++ }
const x = new Float32Array([1,0])
const y = new Float32Array([0,1])
const pairs = Array.from({length:121}, (_,file_id) => ({file_id, vector:file_id ? y : x}))
eq(measurePairCos(pairs).maxPairCos,1)
eq(measurePairCos([{file_id:1,vector:x},{file_id:1,vector:y}]).maxPairCos,null)
eq(measurePairCos(pairs.map((r,i) => i ? r : {...r, vector:new Float32Array([1,0,0])})).maxPairCos,null)
const long = new Float32Array(1024).fill(1)
eq(measurePairCos(Array.from({length:600},(_,file_id)=>({file_id,vector:long}))).maxPairCos,null)

const kbm = {riverMemo:{effectiveSupport:{maxProjectionNodes:17},riverObservability:{epsilon:1e-8},
  directAnchor:{semanticThreshold:0.437}, candidateSuperset:{maxUnionCandidates:128}}}
eq(pipelineConfig(kbm).maxFieldProjectionNodes,17)
eq(topologyConfig(kbm).omegaEpsilon,1e-8)
eq(topologyConfig(kbm).semanticAnchorThreshold,0.437)
eq(topologyConfig(kbm).maxUnionCandidates,128)
const caps={riverMemo:{topology:{differentiaMixingCap:0,fieldResonanceCap:0}}}
eq(topologyConfig(caps),{warpedChunks:true,differentiaMixingCap:0,fieldResonanceCap:0})
eq(graphConfig(caps),{})
eq(topologyConfig({riverMemo:{topology:{differentiaMixingCap:2,fieldResonanceCap:-1}}}),
   {warpedChunks:true,differentiaMixingCap:1,fieldResonanceCap:0})
eq(graphConfig({...caps,orderedCooccurrence:{semanticGainMode:'identityOnly'}}),
   {orderedCooccurrence:{semanticGainMode:'identityOnly'}})

const body = '# 手册\n\n' + '无关的旧背景。'.repeat(200) + '切换回滚保护需要预热。'
const found = textEvidence('回滚保护',[{id:1,content:body}]).get(1)
eq(passage(body,found,120).includes('需要预热'),true)
eq(passage(body,found,1).length < 5,true)
eq(wantsCurrent('最新发布版本'),true)
eq(wantsCurrent('以前发布的版本和现在有何不同'),false)
eq(wantsCurrent('v1.23 当前可用吗'),false)
eq(evidenceBonus(textEvidence('端口 42',[{id:1,content:'199942'}]).get(1)),0)

const records = Array.from({length:10}, (_,i) => ({
  id:i+1, file_id:i+1, vector:i === 1 ? new Float32Array([0.98,0.2]) : x,
  content:i===1 ? '# 引擎 v2.20 已发布\n\n新部署记录' : '# 引擎 v2.19 已发布\n\n旧部署记录',
}))
const owners = new Map(records.map(({id}) => [id, {fileId:id, diaryName:'Test',
  writtenAt:Date.now() - (id===2 ? 0 : 86400000),path:id===2 ? '2026-11-22-new.md' : '2026-11-21-old.md'}]))
let calls = 0
let passed
const deps = {dimension:2,
  store:{chunks:()=>records, chunkOwners:()=>owners, supersessions:()=>new Map(), kvGet:()=>null},
  embed:{embed:async texts=>texts.map(t=>t==='别名'? y:x)},
  engine:{isLoaded:true, ensureArtifactLocked:async()=>{}, runExclusive:fn=>fn(),
    runPipeline:async (...args)=>{calls++;passed=args;return {metadata:{observationHandle:'handle'},enhancedVector:y,elapsedMs:1}},
    rerankTopologyV3: async ()=>({})}}
const opts = {k:1, tokenBudget:3000, dynamicK:1, gate:false, gateThreshold:0.55,
  mode:'topology_v3', hybridEvidence:true, minKnnForReward:0.6, queryId:'control'}
const current = await recall(deps,'引擎当前部署版本',{...opts,ghostTags:['别名']})
eq(current.selected[0].id,2)
eq(current.diagnostics.enhancedVectorCos,0)
eq([...passed[5]],[0,1])
eq((await recall(deps,'引擎当前部署版本',{...opts,knnOnly:true})).selected[0].id,1)
eq(calls,1)
const day = '2026-11-22'
eq((await recall(deps,'旧部署',{...opts,timeRange:{from:day,to:day}})).selected[0].id,2)
eq((await recall(deps,'引擎',{...opts,timeRange:{from:'2020',to:'2021'}})).fallbackReason,'no-candidates-in-time-range')
deps.store.supersessions = () => new Map([[2,{newFileId:1}]])
eq((await recall(deps,'引擎当前部署版本',opts)).selected[0].id,1)
deps.embed.embed = async texts => texts.map(()=>y)
eq((await recall(deps,'引擎当前部署版本',{...opts,gate:true,passive:true})).fallbackReason,'gate-below-threshold')
deps.embed.embed = async texts => texts.map(()=>new Float32Array([NaN,1]))
eq((await recall(deps,'引擎',opts)).fallbackReason,'embed-invalid-vector')
// An older passage supplies the only visible answer to one part of a query.
// Other passages may be redundant, superseded or truncated by the budget.
const floorRows = Array.from({length:60}, (_,i)=>({
  id:i+1, file_id:i+1, content:['网关鉴权', '回滚步骤与鉴权', '网关鉴权', '昨日更新网关'][i] ?? '背景',
  vector:new Float32Array([1,i*0.35]),
}))
const epoch = Date.now()
const floorOwners = new Map(floorRows.map(({id})=>[id,{fileId:id,diaryName:'Test',
  writtenAt:epoch-(id===4 ? 1 : 15)*86400000,path:id===4?'2026-11-22.md':'2026-11-07.md'}]))
const floorDeps = {...deps, store:{...deps.store,chunks:()=>floorRows,chunkOwners:()=>floorOwners,supersessions:()=>new Map()},
  embed:{embed:async texts=>texts.map(()=>x)}}
const floor = async (k,more={}) => (await recall(floorDeps,'网关鉴权 回滚步骤',{...opts,k,passive:true,
  recencyFloorDays:7,...more})).selected.map(r=>r.id)
eq(await floor(2,{recencyFloorDays:0}),[1,2])
eq(await floor(2),[1,2])
eq(await floor(3),[1,2,4])
floorRows[1].vector=new Float32Array([1,1.6])
floorRows[3].vector=new Float32Array([1,2])
eq(await floor(3),[1,3,2])
floorRows[1].vector=new Float32Array([1,0.35])
floorRows[3].vector=new Float32Array([1,1.05])
eq(await floor(2,{timeRange:{from:'2026-11-07',to:'2026-11-07'}}),[1,2])
floorRows[3].content='昨日更新网关及回滚步骤'
eq(await floor(2),[1,4])
floorDeps.store.supersessions=()=>new Map([[4,{newFileId:1}]])
eq(await floor(2),[1,2])
console.log('PASS',count,'recall controls')
