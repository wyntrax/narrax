'use client';
import {useEffect,useState,type ReactNode} from 'react';
import {useTranslations,useLocale} from 'next-intl';
import {tradeCopy} from '@/features/trade/copy';
import {isSolanaAddress} from '@narra/shared';
import {ArrowDownUp,Bell,Bot,Briefcase,ChartColumn,Coins,FlaskConical,LayoutDashboard,LockKeyhole,LogOut,Menu,Orbit,PanelLeftClose,PanelLeftOpen,Radar,Search,Settings,ShieldCheck,Wallet,X,ArrowUpRight} from 'lucide-react';
import {Link,usePathname,useRouter} from '@/i18n/navigation';
import {BrandMark} from '@/components/brand-mark';
import {BrandLogo} from '@/components/brand-logo';
import {PoweredBy} from '@/components/powered-by';
import {ThemeToggle,LocaleToggle} from '@/components/toggles';
import {Dialog} from '@/components/ui/primitives';
import {useAuth} from '@/components/auth/context';
import {hasFeature,useResearch,useResearchQuery} from './session';
import {MarketPreviewSchema,UnreadAlertsSchema} from './contracts';
import {Locked,useFormat,researchErrorKey} from './ui';
import {routeFeature} from './route-access';
import {ChatPage} from './chat';
import {MeSchema} from '@/features/admin/contracts';
import './research-pages.css';

const coreNav=[
 {href:'/app',key:'overview',icon:LayoutDashboard},
 {href:'/app/radar',key:'radar',icon:Radar},
 {href:'/app/opportunities',key:'opportunities',icon:Orbit},
 {href:'/app/tokens',key:'tokens',icon:Coins},
 {href:'/app/trade',key:'trade',icon:ArrowDownUp},
 {href:'/app/smart-money',key:'smartMoney',icon:Wallet},
 {href:'/app/portfolio',key:'portfolio',icon:Briefcase},
 {href:'/app/settings',key:'settings',icon:Settings},
] as const;

const mobileNav=[
 coreNav[0],
 coreNav[1],
 coreNav[3],
 coreNav[5],
 coreNav[6],
] as const;

const commandRoutes=[
 {href:'/app',key:'overview',icon:LayoutDashboard},
 {href:'/app/radar',key:'radar',icon:Radar},
 {href:'/app/opportunities',key:'opportunities',icon:Orbit},
 {href:'/app/tokens',key:'tokens',icon:Coins},
 {href:'/app/trade',key:'trade',icon:ArrowDownUp},
 {href:'/app/smart-money',key:'smartMoney',icon:Wallet},
 {href:'/app/portfolio',key:'portfolio',icon:Briefcase},
 {href:'/app/alerts',key:'alerts',icon:Bell},
 {href:'/app/analytics',key:'analytics',icon:ChartColumn},
 {href:'/app/backtests',key:'backtest',icon:FlaskConical},
 {href:'/app/agent',key:'agent',icon:Bot},
 {href:'/app/settings',key:'settings',icon:Settings},
] as const;

export function ResearchShell({children,theme}:{children:ReactNode;theme:string}){
  const t=useTranslations('workspace'),pathname=usePathname(),router=useRouter(),auth=useAuth();
  const locale=useLocale()==='id'?'id':'en',id=locale==='id',trade=tradeCopy[locale];
  const navLabel=(key:string)=>key==='trade'?trade.title:t(key);
  const {access}=useResearch();
  const feature=routeFeature(pathname),locked=!!feature&&!hasFeature(access,feature);
  const chatAllowed=hasFeature(access,'research.chat');
  const isAdmin=useResearchQuery('me',MeSchema).data?.isAdmin===true;
  const unread=useResearchQuery('alerts/unread-count',UnreadAlertsSchema,true,30000);
  const count=unread.isError?null:unread.data?.unread;
  const badge=count?`${count>99?'99':count}${count>99||unread.data?.capped?'+':''}`:null;
  const items=[...coreNav,...(isAdmin?[{href:'/app/admin',key:'admin',icon:ShieldCheck}]:[])];
  const cmdItems=[...commandRoutes,...(isAdmin?[{href:'/app/admin',key:'admin',icon:ShieldCheck}]:[])];

  const [collapsed,setCollapsed]=useState(false),[mobile,setMobile]=useState(false),[signingOut,setSigningOut]=useState(false),[logoutError,setLogoutError]=useState(false);
  const [cmdOpen,setCmdOpen]=useState(false),[cmdQuery,setCmdQuery]=useState('');
  const [aiOpen,setAiOpen]=useState(false),[aiMounted,setAiMounted]=useState(false);

  useEffect(()=>{
   const onKey=(e:KeyboardEvent)=>{
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){
     e.preventDefault();
     setCmdOpen(open=>!open);
    }else if(e.key==='Escape'&&aiOpen&&!cmdOpen){
     setAiOpen(false);
    }
   };
   window.addEventListener('keydown',onKey);
   return()=>window.removeEventListener('keydown',onKey);
  },[aiOpen,cmdOpen]);

  const toggleAi=()=>{
   if(!aiOpen&&chatAllowed)setAiMounted(true);
   setAiOpen(open=>!open);
  };

  const signOut=()=>{setSigningOut(true);setLogoutError(false);void auth.logout().catch(()=>setLogoutError(true)).finally(()=>setSigningOut(false));};
  const isCurrent=(href:string,key:string)=>(href==='/app'?pathname===href:pathname.startsWith(href))
   ||(key==='radar'&&pathname.startsWith('/app/narratives/'))
   ||(key==='overview'&&pathname.startsWith('/app/briefing'))
   ||(key==='tokens'&&pathname.startsWith('/app/personal-radar'))
   ||(key==='smartMoney'&&pathname.startsWith('/app/investigation'))
   ||(key==='portfolio'&&pathname.startsWith('/app/theses'))
   ||(key==='settings'&&(pathname.startsWith('/app/alerts')||pathname.startsWith('/app/analytics')||pathname.startsWith('/app/backtests')||pathname.startsWith('/app/agent')));

  const renderLink=({href,key,icon:Icon}:typeof items[number],close=false,compact=false)=>{
   const required=routeFeature(href),denied=!!required&&!hasFeature(access,required);
   const label=navLabel(key);
   const name=denied?`${label} · ${t('locked')}`:label;
   return <Link key={href} href={href} prefetch={false} className={denied?'nav-feature-locked':undefined} data-locked={denied||undefined} aria-label={name} title={denied?`${name} · ${t('requiredTier',{tier:access.features[required!]?.requiredTier??'PRO'})}`:collapsed&&!compact?label:undefined} aria-current={isCurrent(href,key)?'page':undefined} onClick={()=>{if(close)setMobile(false);}}><Icon size={18} aria-hidden="true"/><span>{label}</span>{denied&&<LockKeyhole size={14} className="nav-feature-lock" aria-hidden="true"/>}</Link>;
  };

  const trimmed=cmdQuery.trim(),mintMatch=isSolanaAddress(trimmed);
  const filteredCmd=cmdItems.filter(item=>!trimmed||navLabel(item.key).toLowerCase().includes(trimmed.toLowerCase())||item.href.toLowerCase().includes(trimmed.toLowerCase()));
  const jumpTo=(href:string)=>{setCmdOpen(false);setCmdQuery('');router.push(href);};

  return <div className={`research-shell ${aiOpen?'':'context-collapsed'} ${collapsed?'sidebar-collapsed':''}`}>
   <IntelligenceBar/>
   <aside className="research-sidebar">
    <Link className="research-brand" href="/" prefetch={false} aria-label="Narrax"><BrandMark/><span>NARRAX</span></Link>
    <p className="sidebar-label">{t('workspace')}</p>
    <nav aria-label={t('navigation')}>{items.map(item=>renderLink(item))}</nav>
    <div className="sidebar-bottom">
     <PoweredBy className="powered-by-side"/>
     <Link href="/early-access" title={t('access')}><ArrowUpRight size={18} aria-hidden="true"/><span>{t('access')}</span></Link>
     <button disabled={signingOut} onClick={signOut} title={t('signOut')}><LogOut size={18} aria-hidden="true"/><span>{t('signOut')}</span></button>
     {logoutError&&<p role="alert">{t('error')}</p>}
     <button onClick={()=>setCollapsed(!collapsed)} aria-label={t(collapsed?'expand':'collapse')} aria-expanded={!collapsed}>{collapsed?<PanelLeftOpen size={18}/>:<PanelLeftClose size={18}/>}<span>{t('collapse')}</span></button>
    </div>
   </aside>

   <div className="research-tools">
    <Dialog.Root open={mobile} onOpenChange={setMobile}>
     <Dialog.Trigger asChild><button className="mobile-research-menu research-control"><Menu size={18} aria-hidden="true"/>{t('menu')}</button></Dialog.Trigger>
     <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay"/>
      <Dialog.Content className="dialog-content research-drawer">
       <Dialog.Title>{t('navigation')}</Dialog.Title>
       <Dialog.Description>{t('workspace')}</Dialog.Description>
       <nav>{cmdItems.map(item=>renderLink(item,true,true))}</nav>
       <Link href="/early-access">{t('access')}</Link>
       <button className="research-control" disabled={signingOut} onClick={signOut}>{t('signOut')}</button>
       {logoutError&&<p role="alert">{t('error')}</p>}
       <Dialog.Close className="research-control">{t('close')}</Dialog.Close>
      </Dialog.Content>
     </Dialog.Portal>
    </Dialog.Root>

    <button type="button" className="research-control ws-cmd-trigger" onClick={()=>setCmdOpen(true)} aria-label={id?'Cari atau lompat (Ctrl+K)':'Search or jump (Cmd+K)'}>
     <Search size={15} aria-hidden="true"/>
     <span className="ws-cmd-placeholder">{id?'Cari halaman atau tempel mint…':'Search pages or paste mint…'}</span>
     <kbd className="ws-cmd-kbd" aria-hidden="true">⌘K</kbd>
    </button>

    <div className="ws-toolbar-actions">
     <Link href="/app/alerts" prefetch={false} className="research-control ws-icon-tool" aria-label={count?`${t('alerts')} · ${t('alUnread',{count})}${unread.data?.capped?'+':''}`:t('alerts')}>
      <Bell size={16} aria-hidden="true"/>
      {badge&&<b className="nav-alert-badge ws-toolbar-badge" aria-hidden="true">{badge}</b>}
     </Link>
     <button type="button" className="research-control ws-ai-trigger" aria-pressed={aiOpen} aria-label={t('agent')} onClick={toggleAi}>
      <Bot size={16} aria-hidden="true"/>
      <span className="ws-ai-label">{id?'Tanya AI':'Ask AI'}</span>
     </button>
    </div>
   </div>

   <Dialog.Root open={cmdOpen} onOpenChange={open=>{setCmdOpen(open);if(!open)setCmdQuery('');}}>
    <Dialog.Portal>
     <Dialog.Overlay className="dialog-overlay"/>
     <Dialog.Content className="dialog-content ws-cmd-dialog">
      <Dialog.Title className="sr-only">{id?'Palet perintah':'Command palette'}</Dialog.Title>
      <Dialog.Description className="sr-only">{id?'Cari halaman atau tempel alamat mint Solana':'Search workspace pages or paste a Solana mint address'}</Dialog.Description>
      <form className="ws-cmd-form" onSubmit={e=>{e.preventDefault();if(mintMatch)jumpTo(`/app/tokens/${encodeURIComponent(trimmed)}`);else if(filteredCmd[0])jumpTo(filteredCmd[0].href);}}>
       <Search size={16} aria-hidden="true"/>
       <input autoFocus type="search" value={cmdQuery} onChange={e=>setCmdQuery(e.target.value)} placeholder={id?'Cari halaman atau tempel alamat mint Solana…':'Search pages or paste a Solana mint address…'}/>
       <Dialog.Close className="ws-cmd-close" aria-label={t('close')}><X size={16} aria-hidden="true"/></Dialog.Close>
      </form>
      <ul className="ws-cmd-list" role="listbox" aria-label={t('navigation')}>
       {mintMatch&&<li><button type="button" onClick={()=>jumpTo(`/app/tokens/${encodeURIComponent(trimmed)}`)}><Coins size={16} aria-hidden="true"/><span>{id?'Buka token':'Open token'}: <code>{trimmed.slice(0,6)}…{trimmed.slice(-4)}</code></span></button></li>}
       {filteredCmd.map(({href,key,icon:Icon})=>{
        const required=routeFeature(href),denied=!!required&&!hasFeature(access,required);
        return <li key={href}><button type="button" onClick={()=>jumpTo(href)}><Icon size={16} aria-hidden="true"/><span>{navLabel(key)}</span>{denied&&<LockKeyhole size={13} className="ws-cmd-lock" aria-hidden="true"/>}</button></li>;
       })}
       {!mintMatch&&!filteredCmd.length&&<li className="ws-cmd-empty">{t('empty')}</li>}
      </ul>
     </Dialog.Content>
    </Dialog.Portal>
   </Dialog.Root>

   <main id="main" className="research-main" tabIndex={-1}><div className="research-wrap">{locked?<Locked tier={access.features[feature!]?.requiredTier}/>:children}<footer className="research-footer"><p className="research-disclaimer">{t('researchOnly')}</p><div className="research-footer-actions"><Link href="/early-access" className="research-control">{t('access')} ↗</Link><LocaleToggle/><ThemeToggle initial={theme} showLabel/></div></footer></div></main>

   {aiOpen&&<div className="ws-ai-backdrop" aria-hidden="true" onClick={()=>setAiOpen(false)}/>}
   {aiOpen&&!chatAllowed&&<aside className="research-context ws-ai-drawer" aria-label={t('agent')}>
    <div className="ws-ai-drawer-head">
     <h2><Bot size={16} aria-hidden="true"/>{t('agent')}</h2>
     <button type="button" className="research-control ws-icon-tool" onClick={()=>setAiOpen(false)} aria-label={t('close')}><X size={15} aria-hidden="true"/></button>
    </div>
    <Locked tier={access.features['research.chat']?.requiredTier}/>
   </aside>}
   {aiMounted&&chatAllowed&&<aside className={`research-context ws-ai-drawer${aiOpen?'':' ws-ai-hidden'}`} aria-label={t('agent')} aria-hidden={!aiOpen||undefined}>
    <div className="ws-ai-drawer-head">
     <h2><Bot size={16} aria-hidden="true"/>{t('agent')}</h2>
     <div className="ws-ai-drawer-head-actions">
      <Link href="/app/agent" className="ws-ai-expand" onClick={()=>setAiOpen(false)}>{id?'Buka penuh':'Full view'} ↗</Link>
      <button type="button" className="research-control ws-icon-tool" onClick={()=>setAiOpen(false)} aria-label={t('close')}><X size={15} aria-hidden="true"/></button>
     </div>
    </div>
    <ChatPage embedded/>
   </aside>}

   <nav className="research-bottom-nav" aria-label={t('navigation')}>{mobileNav.map(item=>renderLink(item,false,true))}</nav>
  </div>;
}

function IntelligenceBar(){const t=useTranslations('workspace'),f=useFormat(),query=useResearchQuery('market-preview',MarketPreviewSchema,true,60000);const bar=query.isError?null:query.data;
 const state=query.isPending?t('snapshotStates.loading'):query.isError?t('snapshotStates.failed'):!bar?t('unavailable'):null;
 return <header className="intelligence-bar" tabIndex={0} aria-label={t('snapshot')} aria-busy={query.isFetching}>
   <span className="intel-sol-item" title={bar?.solUsd?t('updated',{at:f.date(bar.solUsd.at)}):undefined}><BrandLogo brand="solana" size={13}/> SOL <b>{state??(!bar?.solUsd?t('snapshotStates.noPrice'):f.usd(bar.solUsd.priceUsd))}</b>{bar?.solUsd?.stale&&<small className="preview-stale">{t('snapshotStates.stalePrice')}</small>}</span>
  <span>{t('heat')} <b>{state??(bar?.narrativeHeat==null?t('snapshotStates.noNarratives'):f.number(bar.narrativeHeat))}</b></span>
   <span>{t('enhance.trackedWallets')} <b>{state??f.number(bar?.trackedWallets,0)}</b></span>
   <span>{t('opportunityCount')} <b>{state??f.number(bar?.opportunities24h,0)}</b></span>
  {query.isError?<button className="research-control" title={t(researchErrorKey(query.error))} disabled={query.isFetching} onClick={()=>void query.refetch()}>{t('retry')}</button>:<span className="snapshot-label" title={query.data?t('updated',{at:f.date(query.data.at)}):undefined}>{t('snapshot')}</span>}
 </header>;
}
