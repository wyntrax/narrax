'use client';
import {TokenIdentity} from './token-identity';
import {useLocale,useTranslations} from 'next-intl';
import * as Tabs from '@radix-ui/react-tabs';
import {useId,useState,type PointerEvent} from 'react';
import {Link} from '@/i18n/navigation';
import {hasFeature,useResearch,useResearchQuery} from './session';
import {SmartWalletsSchema,WalletDetailSchema,WalletTradesSchema} from './contracts';
import {isSolanaAddress} from '@narra/shared';
import {pagePath} from './api';
import {usePagination} from './pagination';
import {PageHeading,Section,Metrics,Facts,DataTable,Loading,ResourceError,Empty,Pager,Stamp,Locked,useFormat} from './ui';
import './smart-money.css';
import {QualificationBadge,WalletFlows,EmergingWallets} from './wallet-research';
import {WalletLookupPanel} from './wallet-lookup';
import {investigationCopy} from '../investigation/copy';
import {InvestigationPage} from '../investigation/page';
import {WalletLeaderboard} from './wallet-ranking';
import {TradeAmount,TradeValuation,TradeValuationNote} from './wallet-trade-values';

const short=(address:string)=>address.length>12?`${address.slice(0,4)}…${address.slice(-4)}`:address;
// Strict: valid base58 that decodes to a 32-byte key. A look-alike string would get a Solscan link that shows nothing.
const validAddress=isSolanaAddress;
function WalletName({address,label}:{address:string;label?:string|null}){return validAddress(address)?<Link href={`/app/smart-money/${encodeURIComponent(address)}`}>{label??short(address)}</Link>:<span>{label??short(address)}</span>;}

type Sort='recent'|'score';
/** A recorded hold time in a compact unit. A missing value stays "unknown", never zero. */
function useHold(){const t=useTranslations('workspace');return (seconds:number|null|undefined)=>{
 if(seconds==null||!Number.isFinite(seconds))return t('unknown');
 if(seconds<90)return t('smHoldSeconds',{value:Math.round(seconds)});
 if(seconds<3600)return t('smHoldMinutes',{value:Math.round(seconds/60)});
 return t('smHoldHours',{value:Math.round(seconds/3600)});};}

const WALLET_STYLES=['NARRATIVE_LEADER','EARLY_MOMENTUM','SWING','ROTATION','SCALPER','FOLLOWER','LONG_HOLD'] as const;

/** Tracked-wallet directory. Scores are labelled unverified model estimates, and a missing value never becomes zero. */
export function SmartMoneyPage(){
  const t=useTranslations('workspace'),[input,setInput]=useState(''),[search,setSearch]=useState(''),[source,setSource]=useState(''),[style,setStyle]=useState(''),[hideAutomated,setHideAutomated]=useState(false),[sort,setSort]=useState<Sort>('recent');
  const {access}=useResearch(),rankingsAllowed=hasFeature(access,'research.smart_money_rankings'),lookupAllowed=hasFeature(access,'research.wallet_detail'),investigationAllowed=hasFeature(access,'research.smart_money_investigation');
  const [tab,setTab]=useState(rankingsAllowed?'rankings':'flows');
  const [lookupAddress,setLookupAddress]=useState<string|null>(null);
 const locale=useLocale()==='id'?'id':'en',id=locale==='id',research=useTranslations('workspace.smartResearch'),inv=investigationCopy[locale];
 const labels={rankings:id?'Peringkat':'Rankings',directory:id?'Direktori wallet':'Wallet directory',flows:research('flows'),emerging:research('emerging'),lookup:id?'Cek instan':'Instant lookup',forensics:inv.suiteInvestigation};
 const inspectWallet=(address:string)=>{setLookupAddress(address);setTab('lookup');};
   return <div className="sm-page"><PageHeading title={t('smartMoney')} body={t('enhance.walletBody')}/>
   <Tabs.Root value={tab} onValueChange={setTab} className="sm-tabs">
    <Tabs.List className="sm-tab-list" aria-label={t('smartMoney')}>{Object.entries(labels).map(([value,label])=><Tabs.Trigger key={value} className="sm-tab" value={value}>{label}{value==='rankings'&&!rankingsAllowed&&<span className="sm-chip">{access.features['research.smart_money_rankings']?.requiredTier??'PRO'}</span>}{value==='forensics'&&!investigationAllowed&&<span className="sm-chip">{access.features['research.smart_money_investigation']?.requiredTier??'PRO'}</span>}</Tabs.Trigger>)}</Tabs.List>
    <Tabs.Content className="sm-tab-panel" value="rankings">{rankingsAllowed?<WalletLeaderboard/>:<Locked tier={access.features['research.smart_money_rankings']?.requiredTier??'PRO'}/>}</Tabs.Content>
    <Tabs.Content className="sm-tab-panel" value="directory">
  <div className="sm-filter-bar">
   <form className="research-search" onSubmit={e=>{e.preventDefault();setSearch(input.trim());}}><label htmlFor="wallet-search">{t('enhance.walletSearch')}</label><div><input id="wallet-search" type="search" maxLength={64} value={input} onChange={e=>setInput(e.target.value)}/><button className="research-control" type="submit">{t('searchButton')}</button>{search&&<button className="research-control" type="button" onClick={()=>{setInput('');setSearch('');}}>{t('clear')}</button>}</div></form>
   <div className="research-filters"><label>{t('trench.source')}<select value={source} onChange={e=>setSource(e.target.value)}><option value="">{t('alAll')}</option>{['MANUAL','IMPORT','DISCOVERED'].map(s=><option key={s} value={s}>{t(`enhance.sources.${s}`)}</option>)}</select></label><label>{t('smStyle')}<select value={style} onChange={e=>setStyle(e.target.value)}><option value="">{t('alAll')}</option>{WALLET_STYLES.map(s=><option key={s} value={s}>{s}</option>)}</select></label><label>{t('smSort')}<select value={sort} onChange={e=>setSort(e.target.value as Sort)}><option value="recent">{t('smSortRecent')}</option><option value="score">{t('smSortScore')}</option></select></label><button type="button" className="research-control" aria-pressed={hideAutomated} onClick={()=>setHideAutomated(!hideAutomated)}>{id?'Sembunyikan bot':'Hide automated'}</button></div>
  </div>
  {sort==='score'&&<p className="research-note">{t('smSortNote')}</p>}
     <WalletList key={`${search}:${source}:${style}:${hideAutomated}:${sort}`} search={search} source={source} style={style} hideAutomated={hideAutomated} sort={sort}/></Tabs.Content>
    <Tabs.Content className="sm-tab-panel" value="flows"><Section title={labels.flows}><p className="research-note">{research('help')}</p><WalletFlows/></Section></Tabs.Content>
    <Tabs.Content className="sm-tab-panel" value="emerging"><Section title={labels.emerging}><EmergingWallets onInspect={lookupAllowed?inspectWallet:undefined}/></Section></Tabs.Content>
    <Tabs.Content className="sm-tab-panel" value="lookup"><Section title={labels.lookup}>{lookupAllowed?<WalletLookupPanel initialAddress={lookupAddress}/>:<Locked tier={access.features['research.wallet_detail']?.requiredTier??'EARLY_ACCESS'}/>}</Section></Tabs.Content>
    <Tabs.Content className="sm-tab-panel" value="forensics"><InvestigationPage embedded/></Tabs.Content>
   </Tabs.Root></div>;
}
function ProfileEvidence({profileAt,score,style,intelligence}:{profileAt:string|null|undefined;score:number|null|undefined;style:string|null|undefined;intelligence:{closedTrades:number;requiredClosedTrades:number;observedTrades:number;windowDays:number;checkedAt:string}|null|undefined}){
 const t=useTranslations('workspace'),f=useFormat();
 if(profileAt)return <span className="sm-evidence sm-recorded"><b>{t('enhance.profileRecorded')}</b><span className="sm-chips">{score!=null&&<span className="sm-chip">{t('smScoreChip',{score:f.number(score)})}</span>}{style&&<span className="sm-chip sm-chip-quiet">{style}</span>}</span><small>{f.date(profileAt)}</small></span>;
 if(intelligence)return <span className="sm-evidence sm-pending"><b>{t('enhance.insufficientHistory')}</b><small>{t('enhance.profileProgress',{closed:intelligence.closedTrades,required:intelligence.requiredClosedTrades,observed:intelligence.observedTrades,days:intelligence.windowDays,at:f.date(intelligence.checkedAt)})}</small></span>;
 return <span className="sm-evidence sm-waiting"><b>{t('enhance.awaitingProfile')}</b><small>{t('enhance.profileRequirement')}</small></span>;
}
function WalletList({search,source,style,hideAutomated,sort}:{search:string;source:string;style:string;hideAutomated:boolean;sort:Sort}){
 const id=useLocale()==='id',t=useTranslations('workspace'),f=useFormat(),paging=usePagination();
 const query=useResearchQuery(pagePath('smart-money/wallets',{sort,...(search?{q:search}:{}),...(source?{source}:{}),...(style?{style}:{}),...(hideAutomated?{excludeAutomated:'true'}:{})},paging.cursor),SmartWalletsSchema,true,60000);
  const items=query.data?.items??[];
 const summary=query.data?.summary;
 return <><div className="market-results-bar"><p>{t('enhance.walletCoverage')}</p><button className="research-control" disabled={query.isFetching} onClick={()=>void query.refetch()}>{t('refresh')}</button></div>
 {query.isError?<ResourceError error={query.error} retry={()=>void query.refetch()}/>:query.isPending?<Loading/>:!items.length?<Empty body={t('enhance.noWallets')}/>:<>
 <Metrics items={[{label:t('enhance.walletsLoaded'),value:summary?.total??items.length},{label:t('enhance.withActivity'),value:items.filter(w=>(w.observedTrades??0)>0).length},{label:t('enhance.withProfile'),value:summary?.withProfile??items.filter(w=>w.profileAt).length},{label:t('enhance.awaitingProfile'),value:summary?.awaitingProfile??items.filter(w=>!w.profileAt).length}]}/>
    <DataTable caption={t('smartMoney')} headers={[t('smWallet'),t('trench.source'),t('enhance.storedTrades'),t('enhance.lastActivity'),t('smProfileEvidence'),t('smWinRate'),t('smPnl'),t('smTrades')]} rows={items.map(w=>({key:w.address,cells:[<span key="wallet"><WalletName address={w.address} label={w.label}/>{w.intelligence?.automation?.automated&&<span className="sm-chip sm-chip-quiet">{id?'Bot':'Automated'}</span>}<small>{short(w.address)}</small>{validAddress(w.address)?<a href={`https://solscan.io/account/${encodeURIComponent(w.address)}`} target="_blank" rel="noopener noreferrer">Solscan ↗</a>:<small>{t('enhance.invalidAddress')}</small>}</span>,w.source?t(`enhance.sources.${w.source}`):t('unknown'),f.number(w.observedTrades,0),f.date(w.lastTradeAt),<div key="evidence"><QualificationBadge value={w.qualification}/><ProfileEvidence profileAt={w.profileAt} score={w.score} style={w.style} intelligence={w.intelligence}/></div>,f.percent(w.winRate),f.number(w.pnl30dSol,2),f.number(w.closedTrades,0)]}))}/>
   <p className="research-note">{t('trench.walletEvidence')}</p>
  </>}<Pager page={paging.page} previous={paging.previous} next={()=>paging.next(query.data?.nextCursor??null)} canNext={!query.isFetching&&!query.isError&&!!query.data?.nextCursor}/></>;
}
function EquityCurve({points}:{points:{at:string;cumulativePnlSol:number}[]}){
 const id=useLocale()==='id',f=useFormat(),gradId=useId(),[hover,setHover]=useState<number|null>(null);
 if(points.length<2)return null;
 const vals=points.map(p=>p.cumulativePnlSol);
 const rawMin=Math.min(0,...vals),rawMax=Math.max(0,...vals);
 const rawSpan=rawMax-rawMin||1;
 const min=rawMin-(rawMin<0?rawSpan*0.08:0),max=rawMax+(rawMax>0?rawSpan*0.08:0),span=max-min||1;
 let runningPeak=0,maxDrawdown=0;
 for(const v of vals){if(v>runningPeak)runningPeak=v;const dd=v-runningPeak;if(dd<maxDrawdown)maxDrawdown=dd;}
 const last=vals[vals.length-1]!,positive=last>=0;
 const activeIdx=hover!=null&&hover>=0&&hover<points.length?hover:points.length-1;
 const active=points[activeIdx]!;
 const prevVal=activeIdx>0?points[activeIdx-1]!.cumulativePnlSol:0;
 const stepDelta=active.cumulativePnlSol-prevVal;
 const w=840,h=220,padL=58,padR=16,padT=16,padB=30;
 const plotW=w-padL-padR,plotH=h-padT-padB;
 const x=(i:number)=>padL+(i/(points.length-1))*plotW;
 const y=(v:number)=>padT+plotH-((v-min)/span)*plotH;
 const zeroY=y(0);
 const linePath=points.map((p,i)=>`${i?'L':'M'}${x(i).toFixed(1)},${y(p.cumulativePnlSol).toFixed(1)}`).join(' ');
 const areaPath=`${linePath} L${x(points.length-1).toFixed(1)},${zeroY.toFixed(1)} L${x(0).toFixed(1)},${zeroY.toFixed(1)} Z`;
 const yTicks=[0,1,2,3].map(step=>min+(span*step)/3);
 const fmtAxis=(v:number)=>Math.abs(v)>=100?v.toFixed(0):Math.abs(v)>=10?v.toFixed(1):v.toFixed(2);
 const fmtShortDate=(iso:string)=>{const d=new Date(iso);return Number.isNaN(+d)?'':d.toLocaleDateString(id?'id-ID':'en-US',{month:'short',day:'numeric'});};
 const xTickIndices=points.length>=3?[0,Math.floor((points.length-1)/2),points.length-1]:[0,points.length-1];
 const fmtSigned=(v:number)=>`${v>0?'+':''}${f.number(v,4)} SOL`;
 const onPointerMove=(event:PointerEvent<SVGSVGElement>)=>{
  const rect=event.currentTarget.getBoundingClientRect();
  if(!rect.width)return;
  const relX=((event.clientX-rect.left)/rect.width)*w;
  const ratio=Math.max(0,Math.min(1,(relX-padL)/plotW));
  setHover(Math.round(ratio*(points.length-1)));
 };
 return <div className="sm-equity-card">
  <div className="sm-equity-head">
   <div className="sm-equity-primary">
    <span className="sm-equity-label">{hover!=null?(id?'Titik dipilih':'Selected point'):(id?'P&L terealisasi (30h)':'30d realised P&L')}</span>
    <div className="sm-equity-value-row">
     <strong className={`sm-equity-main ${active.cumulativePnlSol>=0?'sm-val-pos':'sm-val-neg'}`}>{fmtSigned(active.cumulativePnlSol)}</strong>
     {hover!=null&&<span className={`sm-chip ${stepDelta>=0?'sm-chip-pos':'sm-chip-neg'}`}>{stepDelta>0?'+':''}{f.number(stepDelta,4)} SOL</span>}
    </div>
    <small className="sm-equity-date">{hover!=null?f.date(active.at):`${f.date(points[0]!.at)} – ${f.date(points[points.length-1]!.at)}`}</small>
   </div>
   <div className="sm-equity-stats">
    <div className="sm-equity-stat"><span>{id?'Puncak':'Peak'}</span><strong>{fmtSigned(rawMax)}</strong></div>
    <div className="sm-equity-stat"><span>{id?'Drawdown maks':'Max drawdown'}</span><strong className={maxDrawdown<0?'sm-val-neg':''}>{f.number(maxDrawdown,4)} SOL</strong></div>
    <div className="sm-equity-stat"><span>{id?'Posisi tertutup':'Closed points'}</span><strong>{f.number(points.length,0)}</strong></div>
   </div>
  </div>
  <div className="sm-equity-plot">
   <svg viewBox={`0 0 ${w} ${h}`} width="100%" className="sm-equity-svg" role="img" aria-label={id?'Kurva ekuitas terealisasi 30 hari':'30-day realised equity curve'} onPointerMove={onPointerMove} onPointerLeave={()=>setHover(null)}>
    <defs>
     <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={positive?'var(--sm-pos)':'var(--sm-neg)'} stopOpacity="0.28"/>
      <stop offset="100%" stopColor={positive?'var(--sm-pos)':'var(--sm-neg)'} stopOpacity="0.01"/>
     </linearGradient>
    </defs>
    {yTicks.map((tick,idx)=><g key={idx}>
     <line x1={padL} x2={w-padR} y1={y(tick)} y2={y(tick)} className="sm-equity-grid"/>
     <text x={padL-8} y={y(tick)+3.5} textAnchor="end" className="sm-equity-axis">{fmtAxis(tick)}</text>
    </g>)}
    <line x1={padL} x2={w-padR} y1={zeroY} y2={zeroY} className="sm-equity-zero"/>
    <path d={areaPath} fill={`url(#${gradId})`}/>
    <path d={linePath} fill="none" stroke={positive?'var(--sm-pos)':'var(--sm-neg)'} strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round"/>
    {hover!=null&&<line x1={x(activeIdx)} x2={x(activeIdx)} y1={padT} y2={padT+plotH} className="sm-equity-crosshair"/>}
    <circle cx={x(activeIdx)} cy={y(active.cumulativePnlSol)} r={hover!=null?4.5:3.5} fill={positive?'var(--sm-pos)':'var(--sm-neg)'} stroke="var(--s1)" strokeWidth="2"/>
    {xTickIndices.map((idx,i)=><text key={idx} x={x(idx)} y={h-8} textAnchor={i===0?'start':i===xTickIndices.length-1?'end':'middle'} className="sm-equity-axis">{fmtShortDate(points[idx]!.at)}</text>)}
   </svg>
  </div>
 </div>;
}
function CopyTradeSimulator({scenarios}:{scenarios:{delaySeconds:number;feePct:number;eligiblePositions:number;skippedTooFast:number;winRate:number|null;netPnlPerSol:number;medianRoi:number|null}[]}){
 const id=useLocale()==='id',f=useFormat();
 if(!scenarios.some(s=>s.eligiblePositions>0||s.skippedTooFast>0))return null;
 const fmtSpan=(s:number)=>s<60?`${s}s`:`${Math.round(s/60)}m`;
 return <Section title={id?'Uji ketahanan durasi & friksi (30h)':'Hold-duration & friction stress test (30d)'}>
  <p className="research-note">{id?'Mengukur berapa banyak posisi tertutup yang bertahan minimal 2x jeda masuk setelah dikurangi estimasi friksi pulang-pergi. Pergeseran harga saat jeda masuk belum dimodelkan, sehingga estimasi profit SOL tidak ditampilkan.':'Measures how many closed positions were held at least 2x the entry delay after subtracting round-trip friction. Entry-price drift during the delay is not modelled, so projected SOL profit is intentionally omitted.'}</p>
  <DataTable caption={id?'Uji ketahanan durasi & friksi':'Hold-duration & friction stress test'} headers={[id?'Jeda masuk':'Entry delay',id?'Durasi tahan min.':'Min. hold (2x)',id?'Friksi pulang-pergi':'Round-trip friction',id?'Bertahan':'Surviving closes',id?'Terlalu cepat':'Skipped (<2x)',id?'Win rate':'Adj. win rate',id?'Median ROI':'Adj. median ROI']} rows={scenarios.map(s=>({key:String(s.delaySeconds),cells:[fmtSpan(s.delaySeconds),fmtSpan(s.delaySeconds*2),f.percent(s.feePct),f.number(s.eligiblePositions,0),f.number(s.skippedTooFast,0),f.percent(s.winRate),f.percent(s.medianRoi)]}))}/>
 </Section>;
}
export function SmartWalletPage({address}:{address:string}){
 const id=useLocale()==='id',t=useTranslations('workspace'),f=useFormat(),hold=useHold(),[side,setSide]=useState(''),query=useResearchQuery(`wallets/${encodeURIComponent(address)}`,WalletDetailSchema,true,60000);
 const back=<Link className="research-back" href="/app/smart-money">← {t('smartMoney')}</Link>;
 if(query.isError)return <>{back}<ResourceError error={query.error} retry={()=>void query.refetch()}/></>;
 if(query.isPending)return <>{back}<Loading/></>;
  const w=query.data;
   const openPositions=w.openPositions?[...w.openPositions.positions].sort((a,b)=>Number(b.remainingCostSol)-Number(a.remainingCostSol)).slice(0,10):[];
   const totalOpenPositions=w.openPositions?.totalPositions??openPositions.length;
   const automation=w.intelligence?.automation;
   const profileNote=<div className="research-notice" role="status">{!w.profile&&<><strong>{t(w.intelligence?'enhance.insufficientHistory':'enhance.awaitingProfile')}</strong><p>{t('enhance.profileRequirement')}</p>{w.intelligence&&<p>{t('enhance.profileProgress',{closed:w.intelligence.closedTrades,required:w.intelligence.requiredClosedTrades,observed:w.intelligence.observedTrades,days:w.intelligence.windowDays,at:f.date(w.intelligence.checkedAt)})}</p>}</>}{w.intelligence?.observedBuys!=null&&<p>{t('enhance.tradeSample',{buys:w.intelligence.observedBuys,sells:w.intelligence.observedSells??0,unmatched:w.intelligence.unmatchedSells??0})}</p>}{w.history&&<p>{t('enhance.historyRepair',{scanned:w.history.scanned,accepted:w.history.accepted,at:f.date(w.history.checkedAt)})}{w.history.capped&&` ${t('enhance.historyCapped')}`}</p>}<button className="research-control" disabled={query.isFetching} onClick={()=>void query.refetch()}>{t('refresh')}</button></div>;
   return <>{back}<PageHeading title={w.label??short(w.address)} body={t('enhance.walletDetailBody')} actions={validAddress(w.address)?<a className="research-control" href={`https://solscan.io/account/${encodeURIComponent(w.address)}`} target="_blank" rel="noopener noreferrer">Solscan ↗</a>:<small>{t('enhance.invalidAddress')}</small>}/><p className="token-address"><code>{w.address}</code></p><Facts items={[{label:t('trench.source'),value:w.source},{label:t('enhance.trackedSince'),value:f.date(w.trackedSince)},{label:t('enhance.profileStatus'),value:w.profile?t('enhance.profileRecorded'):t(w.intelligence?'enhance.insufficientHistory':'enhance.awaitingProfile')}]}/>
    <QualificationBadge value={w.qualification}/>{automation?.automated&&<div className="research-notice" role="status"><strong>{id?'Pola swap otomatis / bot terdeteksi':'Automated / bot-like swap pattern detected'}</strong><p>{id?`${f.number(automation.tradesPerDay,1)} swap/hari · ${automation.openPositionCount} posisi terbuka · Sinyal: ${automation.reasons.join(', ')}`:`${f.number(automation.tradesPerDay,1)} swaps/day · ${automation.openPositionCount} open positions · Signals: ${automation.reasons.join(', ')}`}</p></div>}{profileNote}
   {w.profile&&<Section title={t('smRecordedProfile')} action={<span className="sm-badge">{t('trench.unverified')}</span>}><p className="research-note">{t('trench.walletEvidence')}</p><Metrics items={[{label:t('score'),value:f.number(w.profile.score)},{label:t('enhance.leaderScore'),value:f.number(w.profile.leaderScore)},{label:t('smStyle'),value:w.profile.style},{label:t('smMedianHold'),value:hold(w.profile.medianHoldSeconds)}]}/><Facts items={[{label:t('smBestPattern'),value:w.profile.bestPattern??t('unknown')},{label:t('smWeakPattern'),value:w.profile.weakPattern??t('unknown')}]}/><Stamp at={w.profile.updatedAt}/></Section>}
   {w.closedSummary&&(w.closedSummary.equityCurve.length>=2||w.closedSummary.topWinners.length>0||w.closedSummary.topLosers.length>0)&&<Section title={id?'Kurva P&L & posisi tertutup terbaik/terburuk (30h)':'30-day equity curve & top closed tokens'}>
    <EquityCurve points={w.closedSummary.equityCurve}/>
    <div className="research-columns">
     {w.closedSummary.topWinners.length>0&&<Section title={id?'Keuntungan terbesar':'Top winners'}><DataTable caption={id?'Keuntungan terbesar':'Top winners'} headers={[t('token'),'P&L · SOL','ROI',t('smMedianHold')]} rows={w.closedSummary.topWinners.map(p=>({key:`${p.tokenId}:${p.closedAt}`,cells:[p.token?<Link key="t" href={`/app/tokens/${encodeURIComponent(p.token.mint)}`}><TokenIdentity symbol={p.token.symbol==='UNKNOWN'?short(p.token.mint):p.token.symbol} name={p.token.name} imageUrl={p.token.imageUrl}/></Link>:<code key="t">{short(p.tokenId)}</code>,<TradeAmount key="pnl" value={p.pnlSol}/>,f.percent(p.roi),hold(p.holdSeconds)]}))}/></Section>}
     {w.closedSummary.topLosers.length>0&&<Section title={id?'Kerugian terbesar':'Top losers'}><DataTable caption={id?'Kerugian terbesar':'Top losers'} headers={[t('token'),'P&L · SOL','ROI',t('smMedianHold')]} rows={w.closedSummary.topLosers.map(p=>({key:`${p.tokenId}:${p.closedAt}`,cells:[p.token?<Link key="t" href={`/app/tokens/${encodeURIComponent(p.token.mint)}`}><TokenIdentity symbol={p.token.symbol==='UNKNOWN'?short(p.token.mint):p.token.symbol} name={p.token.name} imageUrl={p.token.imageUrl}/></Link>:<code key="t">{short(p.tokenId)}</code>,<TradeAmount key="pnl" value={p.pnlSol}/>,f.percent(p.roi),hold(p.holdSeconds)]}))}/></Section>}
    </div>
   </Section>}
   {w.copySimulation&&w.copySimulation.length>0&&<CopyTradeSimulator scenarios={w.copySimulation}/>}
   <Section title={t('enhance.openPositions')}>
    <p className="research-note">{t('enhance.openPositionsScope')}</p>
    {w.openPositions&&<p className="research-note">{t('enhance.openPositionsTop')}</p>}
    {w.openPositions?.capped&&<p className="research-note">{t('enhance.openPositionsCapped')}</p>}
    {w.openPositions&&totalOpenPositions>openPositions.length&&<p className="research-note">{t('enhance.openPositionsMore',{shown:openPositions.length,total:totalOpenPositions})}</p>}
    {w.openPositions&&w.openPositions.positions.some(p=>p.token&&(p.token.symbol==='UNKNOWN'||p.token.name==='Unknown'))&&<p className="research-note">{t('enhance.openPositionsUnresolved')}</p>}
    {w.openPositions==null?<p>{t('enhance.openPositionsUnavailable')}</p>:!openPositions.length?<Empty body={t('enhance.noOpenPositions')}/>:<DataTable caption={t('enhance.openPositions')} headers={[t('enhance.openToken'),t('enhance.openQuantity'),t('enhance.openRemainingCost'),t('enhance.openOpened'),t('enhance.openLastSwap'),t('enhance.openPrice')]} rows={openPositions.map(position=>{const unresolved=!!position.token&&(position.token.symbol==='UNKNOWN'||position.token.name==='Unknown');return {key:position.entryTradeId,cells:[
      position.token?<Link key="token" href={`/app/tokens/${encodeURIComponent(position.token.mint)}`}><TokenIdentity symbol={unresolved?short(position.token.mint):position.token.symbol} name={unresolved?t('enhance.unresolvedToken'):position.token.name} imageUrl={position.token.imageUrl}/>{position.partiallySold&&<small>{t('enhance.partiallySold')}</small>}</Link>:<span key="token"><code>{short(position.tokenId)}</code>{position.partiallySold&&<small>{t('enhance.partiallySold')}</small>}</span>,
      <span key="quantity">{Number.isFinite(Number(position.quantity))?f.number(Number(position.quantity),2):position.quantity}</span>,
      <TradeAmount key="cost" value={Number(position.remainingCostSol)}/>,
      f.date(position.openedAt),
      f.date(position.lastTradeAt),
      position.priceUsd==null?t('unknown'):<span key="price">{f.usd(position.priceUsd)}{Number.isFinite(Number(position.quantity))&&<small>{`≈ ${f.usd(Number(position.quantity)*position.priceUsd)}`}</small>}<small>{f.date(position.priceAt)}{position.priceStale&&` · ${t('lastObserved')}`}</small></span>,
    ]}})}/>}
   </Section>
   {w.onchainHoldings&&w.onchainHoldings.holdings.length>0&&<Section title={id?'Saldo token on-chain terverifikasi':'Verified on-chain SPL holdings'}>
    <p className="research-note">{id?`Diperiksa ${f.date(w.onchainHoldings.checkedAt)} · ${w.onchainHoldings.totalHoldings} total token${w.onchainHoldings.totalValueUsd!=null?` · Total ${f.usd(w.onchainHoldings.totalValueUsd)}`:''}${w.onchainHoldings.concentratedHoldings?` · ${w.onchainHoldings.concentratedHoldings} kepemilikan terkonsentrasi setara likuiditas pool`:''}`:`Checked ${f.date(w.onchainHoldings.checkedAt)} · ${w.onchainHoldings.totalHoldings} total holdings${w.onchainHoldings.totalValueUsd!=null?` · Total ${f.usd(w.onchainHoldings.totalValueUsd)}`:''}${w.onchainHoldings.concentratedHoldings?` · ${w.onchainHoldings.concentratedHoldings} concentrated pool-size holdings`:''}`}</p>
    <DataTable caption={id?'Saldo on-chain':'On-chain SPL holdings'} headers={[t('token'),t('enhance.openQuantity'),'USD','24h']} rows={w.onchainHoldings.holdings.slice(0,15).map(h=>({key:h.mint,cells:[<Link key="t" href={`/app/tokens/${encodeURIComponent(h.mint)}`}><TokenIdentity symbol={h.symbol??short(h.mint)} name={h.name??short(h.mint)}/></Link>,f.number(h.balance,4),h.valueUsd!=null?f.usd(h.valueUsd):t('unknown'),h.h24PriceChangePct!=null?`${h.h24PriceChangePct>=0?'+':''}${h.h24PriceChangePct.toFixed(1)}%`:t('unknown')]}))}/>
   </Section>}
   <Section title={t('enhance.transactions')}><p className="research-note">{t('enhance.walletEvidence')}</p><div className="research-filters"><label>{t('enhance.tradeSide')}<select value={side} onChange={e=>setSide(e.target.value)}><option value="">{t('alAll')}</option><option value="BUY">{t('enhance.buy')}</option><option value="SELL">{t('enhance.sell')}</option></select></label></div><WalletTrades key={`${address}:${side}`} address={address} side={side}/></Section>
  <Section title={t('enhance.narrativeActivity')}><p className="research-note">{t('enhance.scanCoverage',{count:w.narrativeHistory.scannedTrades,days:w.narrativeHistory.lookbackDays})}{w.narrativeHistory.scanCapped&&` · ${t('anTruncated')}`}</p>{w.narrativeHistory.items.length?<DataTable caption={t('enhance.narrativeActivity')} headers={[t('name'),t('enhance.buy'),t('enhance.sell'),t('enhance.lastActivity')]} rows={w.narrativeHistory.items.map(n=>({key:n.slug,cells:[<Link key="n" href={`/app/narratives/${encodeURIComponent(n.slug)}`}>{n.name}</Link>,n.buys,n.sells,f.date(n.lastAt)]}))}/>:<Empty body={t('enhance.noNarrativeTrades')}/>}</Section>
   <details className="research-history"><summary>{t('trench.historicalModels')}</summary><p className="research-notice">{t('trench.walletEvidence')}</p>{w.profile?<><Metrics items={[{label:t('score'),value:f.number(w.profile.score)},{label:t('smStyle'),value:w.profile.style},{label:t('enhance.leaderScore'),value:f.number(w.profile.leaderScore)}]}/><Stamp at={w.profile.updatedAt}/></>:<p>{t('enhance.profileRequirement')}</p>}{Object.entries(w.performance).map(([window,m])=><Section key={window} title={window}><Metrics items={[{label:t('smWinRate'),value:f.percent(m.winRate)},{label:t('enhance.pnlSol'),value:f.number(m.pnlSol,2)},{label:t('smTrades'),value:f.number(m.closedTrades,0)},{label:t('smAvgRoi'),value:f.percent(m.avgRoi)}]}/><Stamp at={m.computedAt}/></Section>)}</details>
  <div className="research-columns"><Section title={t('smCluster')}>{w.cluster?<><p>{t('smInferred')} · {w.cluster.label??t('smCluster')} · {t('confidence')}: {w.cluster.confidence}</p><ul>{w.cluster.members.map(m=><li key={m.address}><Link href={`/app/smart-money/${encodeURIComponent(m.address)}`}>{m.label??short(m.address)}</Link></li>)}</ul></>:<p>{t('smNoCluster')}</p>}</Section><Section title={t('enhance.funding')}>{w.funding?<><Facts items={[{label:t('enhance.status'),value:w.funding.status},{label:t('enhance.amountSol'),value:f.number(w.funding.amountSol)},{label:t('enhance.recordedAt'),value:f.date(w.funding.fundedAt)}]}/>{w.funding.funder&&<a href={`https://solscan.io/account/${encodeURIComponent(w.funding.funder)}`} target="_blank" rel="noopener noreferrer">{short(w.funding.funder)} ↗</a>}<Stamp at={w.funding.checkedAt}/></>:<p>{t('unavailable')}</p>}</Section></div></>;
}
function WalletTrades({address,side}:{address:string;side:string}){
 const t=useTranslations('workspace'),f=useFormat(),paging=usePagination(),query=useResearchQuery(pagePath(`wallets/${encodeURIComponent(address)}/trades`,side?{side}:{},paging.cursor),WalletTradesSchema,true,60000);
   return <><TradeValuationNote/>{query.isError?<ResourceError error={query.error} retry={()=>void query.refetch()}/>:query.isPending?<Loading/>:query.data.items.length?<DataTable caption={t('enhance.transactions')} headers={[t('enhance.recordedAt'),t('token'),t('enhance.tradeSide'),t('enhance.amountSol'),'USD',t('trench.marketCap'),t('enhance.transaction')]} rows={query.data.items.map(trade=>({key:trade.id,cells:[f.date(trade.at),<Link key="token" href={`/app/tokens/${encodeURIComponent(trade.token.mint)}`}><TokenIdentity symbol={trade.token.symbol==='UNKNOWN'?trade.token.name&&trade.token.name!=='Unknown'?trade.token.name:short(trade.token.mint):trade.token.symbol} name={trade.token.name&&trade.token.name!=='Unknown'?trade.token.name:undefined} imageUrl={trade.token.imageUrl}/></Link>,t(trade.side==='BUY'?'enhance.buy':'enhance.sell'),<TradeAmount key="sol" value={trade.amountSol}/>,<TradeValuation key="usd" value={trade.amountUsd} kind="usd" observation={trade.evidence?.sol}/>,<TradeValuation key="cap" value={trade.marketCapUsd} kind="cap" observation={trade.evidence?.market} fdv={trade.evidence?.market?.marketCapIsFdv} reasons={trade.evidence?.reasons}/>,/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(trade.signature)?<a key="tx" href={`https://solscan.io/tx/${encodeURIComponent(trade.signature)}`} target="_blank" rel="noopener noreferrer">{short(trade.signature)} ↗</a>:t('enhance.noSignature')]}))}/>:<Empty body={t('enhance.noTransactions')}/>}<Pager page={paging.page} previous={paging.previous} next={()=>paging.next(query.data?.nextCursor??null)} canNext={!query.isFetching&&!query.isError&&!!query.data?.nextCursor}/></>;
}
