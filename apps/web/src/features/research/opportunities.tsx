'use client';
import {useState,useEffect,useRef,type RefObject} from 'react';
import {useLocale,useTranslations} from 'next-intl';
import {ChevronDown,Info,RefreshCw,TrendingDown,TrendingUp,Users} from 'lucide-react';
import {LATEST_EVIDENCE_MAX_AGE_MS,type LatestEvidence} from '@narra/shared';
import {Link} from '@/i18n/navigation';
import {useResearchQuery} from './session';
import {OpportunitiesSchema,AnalysisSchema,TokenSchema,type Opportunity} from './contracts';
import {pagePath} from './api';
import {usePagination} from './pagination';
import {PageHeading,Section,Metrics,Loading,ResourceError,Empty,Pager,Stamp,useFormat} from './ui';
import {ApiError} from '@/lib/api';
import {TokenIdentity} from './token-identity';
import {SafetyEvidence} from './safety-evidence';
import {LatestObservedEvidence} from './latest-evidence';
import './research-pages.css';

function scoreTone(score:number){
 if(score>=65)return 'pos';
 if(score>=45)return 'accent';
 return 'neutral';
}

function freshEvidenceCount(value?:LatestEvidence){
 if(!value)return 0;
 const keys=['market','holders','risk','rugcheck','tradeability'] as const;
 const now=Math.max(Date.now(),Date.parse(value.checkedAt));
 return keys.filter(key=>{
  const row=value[key];
  if(!row||row.state!=='FRESH')return false;
  const at=Date.parse(row.at??'');
  return Number.isFinite(at)&&at<=now&&now-at<=LATEST_EVIDENCE_MAX_AGE_MS[key];
 }).length;
}

function evidenceTone(count:number){
 if(count>=5)return 'pos';
 if(count>=3)return 'warn';
 return 'muted';
}

function shortAddr(address:string){
 return address.length>10?`${address.slice(0,4)}…${address.slice(-4)}`:address;
}

function decisionTone(action?:string|null){
 if(action==='BUY')return 'pos';
 if(action==='SELL'||action==='REDUCE')return 'neg';
 if(action==='WATCH'||action==='HOLD')return 'accent';
 return 'muted';
}

function severityTone(severity:string){
 const s=severity.toUpperCase();
 if(s==='HIGH'||s==='CRITICAL')return 'neg';
 if(s==='MEDIUM')return 'warn';
 return 'muted';
}

export function OpportunitiesPage({embedded=false}:{embedded?:boolean}){
 const t=useTranslations('workspace');
 return <div className="rp-page opportunities-page">
  {!embedded&&<PageHeading title={t('opportunities')} body={t('enhance.ideasBody')} actions={<Link className="research-control" href="/app/tokens">{t('enhance.openScreener')} ↗</Link>}/>}
  <details className="idea-guide"><summary>{t('enhance.howIdeas')}</summary><div className="idea-workflow">{['discover','evaluate','verify'].map((step,i)=><div key={step}><b>0{i+1}</b><strong>{t(`enhance.${step}`)}</strong><p>{t(`enhance.${step}Body`)}</p></div>)}</div></details>
  <div className="rp-banner"><Info size={15} aria-hidden="true"/><p>{t('enhance.ideaBanner')}</p></div>
  <RecordedOpportunities/>
 </div>;
}

function preferredScrollBehavior():ScrollBehavior{
 return window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth';
}

function RecordedOpportunities(){
 const t=useTranslations('workspace'),locale=useLocale(),isId=locale==='id',f=useFormat(),paging=usePagination(),[selected,setSelectedState]=useState<string>(),[sort,setSort]=useState('score'),[detailOpen,setDetailOpen]=useState(true),[reviewCount,setReviewCount]=useState(0),[expandedIds,setExpandedIds]=useState<Record<string,boolean>>({});
 const setSelected=(id:string)=>{setSelectedState(id);setReviewCount(count=>count+1);};
 const toggleExpanded=(id:string)=>setExpandedIds(prev=>({...prev,[id]:!prev[id]}));
 // This mixed endpoint also returns the user's own analyses. Do not block it using a shared-feature tier check.
 const query=useResearchQuery(pagePath('opportunities',{},paging.cursor),OpportunitiesSchema,true,30000);
 const rows=query.data?[...query.data.items].sort((a,b)=>sort==='score'?b.score-a.score:Date.parse(b.createdAt)-Date.parse(a.createdAt)):[];
 const current=rows.find(o=>o.id===selected)??rows[0];
 const detail=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(!detailOpen||reviewCount===0)return;detail.current?.scrollIntoView({behavior:preferredScrollBehavior(),block:'start'});detail.current?.focus({preventScroll:true});},[detailOpen,selected,reviewCount]);
 return <>
  <div className="rp-toolbar">
   <div className="rp-toolbar-left">
    <div className="research-filters"><label>{t('sort')}<select value={sort} onChange={e=>setSort(e.target.value)}><option value="score">{t('scoreSort')}</option><option value="recent">{t('recentSort')}</option></select></label></div>
    <p className="research-note">{t('loadedPageOnly')} {t('enhance.ideaCoverage')}</p>
   </div>
   <button className="research-control rp-refresh" disabled={query.isFetching} onClick={()=>void query.refetch()}>
    <RefreshCw size={14} className={query.isFetching?'rp-spin':undefined} aria-hidden="true"/>
    {t('refresh')}
   </button>
  </div>

  {query.isError?<ResourceError error={query.error} retry={()=>void query.refetch()}/>:query.isPending?<Loading/>:!rows.length?<Empty body={t('enhance.noIdeas')}/>:<>
   <Metrics items={[
    {label:t('enhance.ideasLoaded'),value:rows.length},
    {label:t('enhance.withAnalysis'),value:rows.filter(o=>o.decision).length},
    {label:t('enhance.linkedNarratives'),value:new Set(rows.flatMap(o=>o.narrative?[o.narrative.slug]:[])).size},
   ]}/>
   <div className="idea-board" aria-label={t('opportunities')}>
    {rows.map(o=>{
     const freshCount=freshEvidenceCount(o.latestEvidence);
     const hasSafety=Boolean(o.radarSafety&&!(o.radarSafety.state==='NOT_RECORDED'&&!o.radarSafety.alertId));
     const sm=o.smartMoney&&o.smartMoney.walletCount>0?o.smartMoney:null;
     const expanded=!!expandedIds[o.id];
     const drawerId=`idea-drawer-${o.id}`;
     return <article className="idea-card" key={o.id} data-selected={current?.id===o.id} data-expanded={expanded}>
      <div className="idea-card-head">
       <Link className="idea-card-token" href={`/app/tokens/${encodeURIComponent(o.token.mint)}`}><TokenIdentity {...o.token} compact/></Link>
       <span className={`rp-pill rp-pill-${scoreTone(o.score)} idea-score-pill`}>{t('score')} {f.number(o.score)}</span>
      </div>

      <div className="idea-meta-strip">
       <p className="idea-narrative-line">
        {o.narrative?<><Link href={`/app/narratives/${encodeURIComponent(o.narrative.slug)}`}>{o.narrative.name}</Link><span className="rp-pill rp-pill-muted">{t(`stages.${o.narrative.stage}`)}</span></>:<span>{t('noLinkedNarrative')}</span>}
       </p>
       {sm&&<span
        className={`rp-pill ${(sm.qualifiedCount??0)>0?'rp-pill-pos':'rp-pill-muted'} idea-sm-pill`}
        title={isId
         ?`Wallet terpantau (24j): ${sm.walletCount}${sm.qualifiedCount!=null?` · ${sm.qualifiedCount} terkualifikasi`:''}`
         :`Tracked wallets (24h): ${sm.walletCount}${sm.qualifiedCount!=null?` · ${sm.qualifiedCount} qualified`:''}`}
       ><Users size={12} aria-hidden="true"/>{sm.walletCount} · +{f.number(sm.netFlowSol,1)} SOL</span>}
      </div>

      <div className="idea-quick-stats">
       <div><span>{t('marketCap')}</span><strong className="rp-num">{f.usd(o.token.marketCapUsd)}</strong></div>
       <div><span>{t('smartResearch.evidence')}</span><strong><span className={`rp-pill rp-pill-${evidenceTone(freshCount)}`}>{freshCount}/5</span></strong></div>
       <div><span>{t('enhance.recordedDecision')}</span><strong><span className={`rp-pill rp-pill-${decisionTone(o.decision?.action)}`}>{o.decision?.action??t('enhance.awaitingAnalysis')}</span></strong></div>
      </div>

      <div id={drawerId} className="idea-card-drawer" aria-hidden={!expanded||undefined}>
       <div className="idea-card-drawer-inner">
        {sm&&sm.wallets.length>0&&<div className="idea-sm-list">
         <span className="idea-drawer-label"><Users size={12} aria-hidden="true"/>{isId?'Wallet terpantau (24j)':'Tracked wallets (24h)'} ({sm.walletCount}{sm.qualifiedCount!=null?` · ${sm.qualifiedCount} ${isId?'terkualifikasi':'qualified'}`:''})</span>
         <ul>
          {sm.wallets.map(w=><li key={w.address}>
           <Link href={`/app/smart-money/${encodeURIComponent(w.address)}`}>{w.label||shortAddr(w.address)}</Link>
           <span className="idea-sm-meta">
            {w.qualified!==undefined&&<span className={`rp-pill ${w.qualified?'rp-pill-pos':'rp-pill-muted'}`}>{w.qualified?(isId?'Terkualifikasi':'Qualified'):(isId?'Belum kualifikasi':'Unqualified')}</span>}
            {w.score!=null&&<span className="rp-pill rp-pill-muted">{f.number(w.score,0)}</span>}
            {w.pnlSol!=null&&<span className="rp-pill rp-pill-muted">{isId?'30h':'30d'} {w.pnlSol>0?'+':''}{f.number(w.pnlSol,1)} SOL</span>}
            <strong className="rp-num">+{f.number(w.netSol,2)} SOL</strong>
           </span>
          </li>)}
         </ul>
        </div>}

        <div className="idea-mini-scores">
         {Object.entries(o.scores).map(([key,value])=><div key={key} className="idea-mini-score">
          <div><span>{t(`scoreLabels.${key}`)}</span><b className="rp-num">{f.number(value,0)}</b></div>
          <div className="score-track" aria-hidden="true"><i style={{width:`${Math.min(100,Math.max(0,value))}%`}}/></div>
         </div>)}
        </div>

        <LatestObservedEvidence value={o.latestEvidence} compact/>
        {hasSafety&&<SafetyEvidence value={o.radarSafety} compact/>}
       </div>
      </div>

      <div className="idea-card-foot">
       <span className="idea-card-date rp-num">{f.date(o.createdAt)}</span>
       <div className="idea-card-actions">
        <button type="button" className="research-control idea-expand-btn" aria-expanded={expanded} aria-controls={drawerId} onClick={()=>toggleExpanded(o.id)}>
         <span>{isId?(expanded?'Tutup':'Perluas'):(expanded?'Collapse':'Expand')}</span>
         <ChevronDown size={13} aria-hidden="true"/>
        </button>
        <button type="button" className="research-control idea-review-btn" aria-pressed={current?.id===o.id} onClick={()=>{setSelected(o.id);setDetailOpen(true);}}>{t('enhance.reviewIdea')} ↘</button>
       </div>
      </div>
     </article>;
    })}
   </div>

   <div className="idea-actions-row">
    <button className="research-control" aria-expanded={detailOpen} onClick={()=>setDetailOpen(!detailOpen)}>{t('trench.historicalModels')}</button>
   </div>
   {detailOpen&&current&&<div ref={detail} tabIndex={-1} className="idea-detail" aria-label={current.token.name}><CurrentQuote mint={current.token.mint}/><OpportunityDetail key={current.id} opportunity={current}/></div>}
  </>}
  <Pager page={paging.page} previous={paging.previous} next={()=>paging.next(query.data?.nextCursor??null)} canNext={!query.isFetching&&!query.isError&&!!query.data?.nextCursor}/>
 </>;
}

function CurrentQuote({mint}:{mint:string}){
 const t=useTranslations('workspace'),f=useFormat(),query=useResearchQuery(`tokens/${encodeURIComponent(mint)}`,TokenSchema,true,60000);
 const token=query.data,m=token?.observation&&!token.observation.stale?token.metrics:null;
 return <Section title={t('enhance.currentQuote')}>{query.isError?<ResourceError error={query.error} retry={()=>void query.refetch()}/>:query.isPending?<Loading/>:m?<><Metrics items={[{label:t('price'),value:f.usd(m.priceUsd)},{label:t('liquidity'),value:f.usd(m.liquidityUsd)},{label:t('volume'),value:f.usd(m.volume24hUsd)}]}/><Stamp at={m.at}/><a href={`https://dexscreener.com/solana/${encodeURIComponent(token!.observation!.pairAddress)}`} target="_blank" rel="noopener noreferrer">DEX Screener ↗</a></>:<p>{t('trench.noMarket')}</p>}<p className="research-note">{t('enhance.quoteSeparate')}</p></Section>;
}

function OpportunityDetail({opportunity:o}:{opportunity:Opportunity}){
 const t=useTranslations('workspace'),f=useFormat(),[analysis,setAnalysis]=useState(!!o.decision),[analysisScroll,setAnalysisScroll]=useState(0);
 const analysisRef=useRef<HTMLDivElement>(null);
 const toggleAnalysis=()=>{
  if(!analysis){
   setAnalysis(true);
   setAnalysisScroll(count=>count+1);
  }else{
   setAnalysis(false);
  }
 };
 return <>
  <Section title={<TokenIdentity {...o.token} compact/>} action={<Link href={`/app/tokens/${encodeURIComponent(o.token.mint)}`}>{t('openToken')} ↗</Link>}>
   <p className="idea-narrative-line">{o.narrative?<><Link href={`/app/narratives/${encodeURIComponent(o.narrative.slug)}`}>{o.narrative.name}</Link><span className="rp-pill rp-pill-muted">{t(`stages.${o.narrative.stage}`)}</span></>:t('noLinkedNarrative')}</p>
   <Stamp at={o.createdAt}/>
   <Metrics items={[{label:t('price'),value:f.usd(o.token.priceUsd)},{label:t('marketCap'),value:f.usd(o.token.marketCapUsd)},{label:t('liquidity'),value:f.usd(o.token.liquidityUsd)},{label:t('attention'),value:f.number(o.attentionGrowth)},{label:t('priceGrowth'),value:f.number(o.priceGrowth)}]}/>
   <h3>{t('breakdown')}</h3>
   <div className="score-breakdown">{Object.entries(o.scores).map(([key,value])=><div key={key}><span>{t(`scoreLabels.${key}`)}</span><b>{f.number(value)}</b><div className="score-track" aria-hidden="true"><i style={{width:`${Math.min(100,Math.max(0,value))}%`}}/></div></div>)}</div>
   <p className="research-note">{t('ogNote')}</p>
   <button type="button" className="research-control" onClick={toggleAnalysis} aria-expanded={analysis}>{t('viewAnalysis')}</button>
  </Section>
  <LatestObservedEvidence value={o.latestEvidence}/>
  <SafetyEvidence value={o.radarSafety}/>
  {analysis&&<div ref={analysisRef} className="rp-analysis-anchor"><AnalysisPanel id={o.id} scrollTrigger={analysisScroll} scrollRef={analysisRef}/></div>}
 </>;
}

function AnalysisPanel({id,scrollTrigger=0,scrollRef}:{id:string;scrollTrigger?:number;scrollRef?:RefObject<HTMLDivElement|null>}){
 const t=useTranslations('workspace'),f=useFormat(),query=useResearchQuery(`opportunities/${encodeURIComponent(id)}/analysis`,AnalysisSchema,true,30000);
 const lastScroll=useRef(0);
 useEffect(()=>{
  if(scrollTrigger===0||query.isPending||lastScroll.current===scrollTrigger)return;
  lastScroll.current=scrollTrigger;
  scrollRef?.current?.scrollIntoView({behavior:preferredScrollBehavior(),block:'end'});
 },[scrollTrigger,query.isPending,scrollRef]);
 if(query.isError&&query.error instanceof ApiError&&query.error.code==='NOT_FOUND')return <Section title={t('analysis')} action={<button className="research-control" disabled={query.isFetching} onClick={()=>void query.refetch()}>{t('refresh')}</button>}><Empty body={t('enhance.analysisCoverage')}/></Section>;
 return <Section title={t('analysis')}>
  {query.isError?<ResourceError error={query.error} retry={()=>void query.refetch()}/>:query.isPending?<Loading/>:<div className="rp-analysis-body">
   <div className="rp-toolbar rp-analysis-meta">
    <p className="research-note">{t('analysisAt',{at:f.date(query.data.analyzedAt)})} · {t('model')}: {query.data.model}</p>
    <span className={`rp-pill rp-pill-${decisionTone(query.data.decision.action)}`}>{query.data.decision.action} · {t('confidence')}: {f.percent(query.data.decision.confidence)}</span>
   </div>
   <p className="rp-analysis-summary">{query.data.decision.summary}</p>
   <div className="rp-analysis-grid">
    {(['bull','bear'] as const).map(side=><div key={side} className={`rp-analysis-card rp-analysis-${side}`}>
     <h3>{side==='bull'?<TrendingUp size={15} aria-hidden="true"/>:<TrendingDown size={15} aria-hidden="true"/>}{t(side)}</h3>
     {query.data[side]?<ul>{[...query.data[side]!.arguments,...query.data[side]!.keyUncertainties].map((point,i)=><li key={i}>{point}</li>)}</ul>:<p className="rp-analysis-empty">{t('unavailable')}</p>}
    </div>)}
   </div>
   <div className="rp-analysis-section">
    <h3>{t('risks')}</h3>
    {query.data.risk?<>
     <ul className="rp-risk-list">{query.data.risk.risks.map((risk,i)=><li key={i}><span className={`rp-pill rp-pill-${severityTone(risk.severity)}`}>{risk.severity} · {risk.code}</span><span>{risk.description}</span></li>)}</ul>
     <p className="research-note rp-analysis-empty">{query.data.risk.maxLossScenario}</p>
    </>:<p className="rp-analysis-empty">{t('unavailable')}</p>}
   </div>
   <div className="rp-analysis-section">
    <h3>{t('guardrails')}</h3>
    {query.data.guardrails.length>0?<ul className="rp-chip-list">{query.data.guardrails.map((rule,i)=><li key={i}>{rule}</li>)}</ul>:<p className="rp-analysis-empty">{t('unavailable')}</p>}
   </div>
   {!!query.data.decision.invalidationConditions?.length&&<div className="rp-analysis-section"><h3>{t('invalidation')}</h3><ul className="rp-chip-list">{query.data.decision.invalidationConditions.map((rule,i)=><li key={i}>{rule}</li>)}</ul></div>}
   <p className="research-note rp-analysis-note">{t('sourceLanguage')} {t('researchOnly')}</p>
  </div>}
 </Section>;
}
