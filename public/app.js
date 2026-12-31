import { DEFAULT_PROJECT_THREAD_LIMIT, DEFAULT_TURN_PAGE_SIZE, MAX_THREAD_LIST_PAGES, PROJECT_THREAD_NO_COLLAPSE_LIMIT, PROJECT_THREAD_PAGE_STEP, THREAD_LIST_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, filterAppModels, filterModelsByQuery, findDirectSlashCommand, getComposerAutocomplete, hasMentionTokenInText, isUnsupportedParamError, mergeThreadLists, modelProviderOf, normalizeModelDisplay, normalizePathKey, pathBasename, removeMentionFromText, resolveComposerPlaceholder, resolveEffectiveModelState } from './ui-core.js';
import { agentMessageText, hasKatexEngine, hasMathSyntax, highlightCodeLines, itemImageReferences, localDownloadUrl, localImageUrl, parseCodexThreadLink, renderAssistantMarkdown, renderFileMarkdown, renderItemImages, setKatexEngine, splitStableMarkdownPrefix, splitUserMessageLinks } from './rendering-core.js';
import { codexIcon, codexIconNodes, hydrateCodexIcons } from './codex-icons.js';
import { codexInterfaceMark } from './codex-brand.js';
import { createDomI18n, createI18n } from './i18n.js';
import { buildApprovalModel, createReviewPreferences, parseUnifiedDiff, permissionRows, splitDiffHunk, splitDisplayPath, summarizeActivity, unifiedDiffFromFileChanges } from './codex-surfaces.js';
import { browserSandboxFor, normalizeBrowserUrl } from './browser-panel.js';
import { NO_ACTIVE_TURN, THREAD_ACTIVE_WRITER, THREAD_NOT_FOUND, bridgeErrorCode, createBridgeError, threadInputErrorMessage } from './bridge-errors.js';
import { beginPending, endPending, reducedMotion, revealScene } from './ui-motion.js';
globalThis.__renderAssistantMarkdown = renderAssistantMarkdown;
const $ = (s) => document.querySelector(s);
const WEBUI_BASE = (() => {
  const value = document.querySelector('meta[name="webui-base"]')?.getAttribute('content') || '';
  return /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(value) ? value : '';
})();
const withBase = path => `${WEBUI_BASE}${path}`;
const TERMINAL_DISABLED = Boolean(document.querySelector('meta[name="webui-no-terminal"]'));

// Safe localStorage helpers (never crash in private mode, quota-full, or corrupt JSON).
function lsGet(key, fallback = null) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : v; } catch { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, String(value)); return true; } catch { return false; }
}
function lsRemove(key) {
  try { localStorage.removeItem(key); } catch {}
}
function lsJsonObj(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
function lsSetBoundedActivity(prefix, key, value, maxKeys = 300) {
  if (!lsSet(key, value)) return;
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    if (keys.length > maxKeys) {
      for (const oldKey of keys.slice(0, keys.length - maxKeys)) localStorage.removeItem(oldKey);
    }
  } catch {}
}

// Lazy loaders for heavy optional libraries & stylesheets (keeps initial load tiny).
const stylesheetLoadPromises = new Map();
function ensureStylesheet(metaName, id) {
  if (stylesheetLoadPromises.has(id)) return stylesheetLoadPromises.get(id);
  const existing = document.getElementById(id);
  if (existing?.sheet) return Promise.resolve(true);
  const href = document.querySelector(`meta[name="${metaName}"]`)?.getAttribute('content');
  if (!href) return Promise.resolve(false);
  const promise = new Promise((resolve) => {
    const link = existing || document.createElement('link');
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) {
        stylesheetLoadPromises.delete(id);
        link.remove();
      }
      resolve(ok);
    };
    const timer = setTimeout(() => done(true), 2500);
    link.addEventListener('load', () => done(true), { once: true });
    link.addEventListener('error', () => done(false), { once: true });
    if (!existing) {
      link.id = id;
      link.rel = 'stylesheet';
      link.href = href;
      document.head.append(link);
    }
  });
  stylesheetLoadPromises.set(id, promise);
  return promise;
}
let katexLoadPromise = null;
function ensureKatexLoaded() {
  const cssPromise = ensureStylesheet('webui-katex-css', 'katexVendorCss');
  if (hasKatexEngine()) return cssPromise;
  if (katexLoadPromise) return katexLoadPromise;
  const src = document.querySelector('meta[name="webui-katex-src"]')?.getAttribute('content') || withBase('/katex.bundle.js');
  katexLoadPromise = Promise.all([
    cssPromise,
    import(src).then(mod => {
      setKatexEngine(mod.default || mod);
      return true;
    }),
  ]).then(([, ok]) => {
    if (ok) rerenderPendingMath();
    return ok;
  }).catch(() => { katexLoadPromise = null; return false; });
  return katexLoadPromise;
}
function rerenderPendingMath() {
  for (const body of document.querySelectorAll('.message-text, .reasoning-output')) {
    if (!body.querySelector('.math-pending')) continue;
    if (body.dataset.raw) {
      streamMarkdownCache.delete(body);
      const extra = body.querySelector('.structured-message-images')?.outerHTML || '';
      body.innerHTML = renderAssistantMarkdown(body.dataset.raw, { cwd: imageCwd() }) + extra;
    }
  }
}
function maybeLoadKatex(text) {
  if (!hasKatexEngine() && hasMathSyntax(text)) void ensureKatexLoaded();
}

let lottieLoadPromise = null;
const motionDataCache = new Map();
function ensureLottieLoaded() {
  if (lottieLoadPromise) return lottieLoadPromise;
  const src = document.querySelector('meta[name="webui-lottie-src"]')?.getAttribute('content') || withBase('/lottie.bundle.js');
  lottieLoadPromise = import(src).then(mod => mod.default || mod).catch(() => { lottieLoadPromise = null; return null; });
  return lottieLoadPromise;
}
let terminalRuntimePromise = null;
function ensureTerminalRuntime() {
  const cssPromise = ensureStylesheet('webui-xterm-css', 'xtermVendorCss');
  if (terminalRuntimePromise) return terminalRuntimePromise;
  const src = document.querySelector('meta[name="webui-terminal-src"]')?.getAttribute('content') || withBase('/terminal.bundle.js');
  terminalRuntimePromise = Promise.all([cssPromise, import(src)]).then(([, mod]) => mod).catch(err => { terminalRuntimePromise = null; throw err; });
  return terminalRuntimePromise;
}

// One-time SVG sprite to avoid duplicating full path trees across hundreds of rows.
function ensureIconSprite() {
  if (document.getElementById('codexIconSprite')) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'codexIconSprite';
  svg.setAttribute('aria-hidden', 'true');
  svg.style.display = 'none';
  for (const [name, markup] of Object.entries(codexIconNodes || {})) {
    const sym = document.createElementNS('http://www.w3.org/2000/svg', 'symbol');
    sym.id = `ci-${name}`;
    sym.setAttribute('viewBox', '0 0 24 24');
    sym.innerHTML = markup;
    svg.append(sym);
  }
  document.body.prepend(svg);
}
function fastIcon(name, className = '') {
  if (!codexIconNodes?.[name]) return codexIcon(name, className);
  return `<span class="icon-slot${className ? ` ${className}` : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><use href="#ci-${name}"></use></svg></span>`;
}
ensureIconSprite();

const i18n=globalThis.__codexWebuiI18n||createI18n();
globalThis.__codexWebuiI18n=i18n;
globalThis.__codexWebuiDomI18n=globalThis.__codexWebuiDomI18n||createDomI18n(i18n);
const t=(message,values)=>i18n.t(message,values);
const state = { ws:null, events:null, transport:'connecting', wsFallbackTimer:null, rpcId:1, pending:new Map(), threads:[], active:null, models:[], selectedModel:'', selectedEffort:'', modelHasEffortOptions:true, modelMissingFromCatalog:false, modelLoadError:false, modelDirtyForThread:false, workspaceContext:null, projectless:false, composerMode:'local', planMode:false, permissionMode:lsGet('codex-webui-permission-mode','default'), permissionProfiles:[], permissionVisibility:{autoReview:true,fullAccess:lsGet('codex-webui-permission-full-access')!=='false'}, goalMode:false, backgroundAgentsVisible:false, cloudStartingState:null, placeholderText:null, composerMentions:[], composerAttachments:[], turnWindow:null, tokenUsage:new Map(), turnUsage:new Map(), items:new Map(), turns:new Map(), turnMeta:new Map(), activities:new Map(), activityItems:new Map(), sideTasks:new Map(), dividers:new Map(), changes:new Map(), requestCards:new Map(), motion:new Map(), turnDiffs:new Map(), activeReview:null, account:null, connected:false, config:{home:'',defaultCwd:'',projectless:false,defaultModel:null,defaultEffort:null} };
let conversationView='chat',traceFilter='all';
const traceViewOpenSteps=new Set();
let accountLoaded = false, permissionProfilesLoaded = false;
let modelMenuView='main',modelMenuQuery='';
let folderBrowse={path:'~',parent:null,selected:null};
const reviewPreferences=createReviewPreferences(lsJsonObj('codex-webui-review-preferences'));
const reviewPatchStates=new Map();
const reviewPatchInFlight=new Set();
const expandedEditedFilesTurns=new Set();
const EDITED_FILES_COLLAPSE_LIMIT=6;
const reviewPatchKey=(threadId,turnId)=>threadId&&turnId?`${threadId}\0${turnId}`:'';
const getReviewPatchState=(review=state.activeReview)=>reviewPatchStates.get(reviewPatchKey(state.active?.id,review?.turnId))||'undo';
const setReviewPatchState=(threadId,turnId,value)=>{const k=reviewPatchKey(threadId,turnId);if(k)reviewPatchStates.set(k,value)};
let sidePanelReturnFocus=null,summaryPanelReturnFocus=null,imageViewerReturnFocus=null;
let bottomPanelLastView=null;
let pendingFullAccessAction='select';
let submittingPrompt=false;
let settingsMobileLayout=matchMedia('(max-width:480px)').matches;
const createTerminalState=(hostId,panelId)=>({hostId,panelId,term:null,fit:null,ws:null,cwd:null,resizeObserver:null,reconnectTimer:null,reconnectAttempts:0,writeChain:Promise.resolve()});
const terminalStates={bottom:createTerminalState('terminalHost','bottomPanel'),side:createTerminalState('sideTerminalHost','sidePanel')};
const browserState={history:[],index:-1,loadTimer:null,loadRequest:0};
const accountRequestGate=createLatestRequestGate();
const accountUsageRequestGate=createLatestRequestGate();
let accountUsage=null;
let accountUsageRefreshTimer;
const workspaceContextRequestGate=createLatestRequestGate();
const permissionProfileRequestGate=createLatestRequestGate();
const threadNavigationRequestGate=createLatestRequestGate();
const modelReloadRequestGate=createLatestRequestGate();
const autocompleteState={match:null,items:[],selected:0,selectedId:'',requestId:0,message:''};
let mentionSearchTimer=null,mentionSearchController=null;
const CATALOG_CACHE_TTL_MS=60_000;
const skillsCatalogGate=createLatestRequestGate();
const pluginsCatalogGate=createLatestRequestGate();
const skillsCatalog={cwd:'',fetchedAt:0,items:[],promise:null,error:''};
const pluginsCatalog={cwd:'',appsThreadId:'',fetchedAt:0,items:[],apps:[],promise:null,error:''};
function invalidateCapabilityCatalogs({clearItems=true}={}){
  skillsCatalogGate.next();
  pluginsCatalogGate.next();
  skillsCatalog.fetchedAt=0;
  skillsCatalog.promise=null;
  pluginsCatalog.fetchedAt=0;
  pluginsCatalog.appsThreadId='';
  pluginsCatalog.promise=null;
  if(clearItems){
    skillsCatalog.items=[];
    skillsCatalog.error='';
    pluginsCatalog.items=[];
    pluginsCatalog.apps=[];
    pluginsCatalog.error='';
  }
}
const pendingThreadApprovals=new Set();
const ACTIVE_THREAD_STORAGE_KEY='codex-webui-active-thread';
const PINNED_THREADS_STORAGE_KEY='codex-webui-pinned-threads';
const UNREAD_THREADS_STORAGE_KEY='codex-webui-unread-threads';
const THREAD_TITLES_STORAGE_KEY='codex-webui-thread-titles';
const SIDEBAR_PROJECT_EXPANSION_KEY='codex-webui-sidebar-project-expansion';
const pinnedThreadIds=(()=>{try{const v=JSON.parse(lsGet(PINNED_THREADS_STORAGE_KEY,'[]'));return new Set(Array.isArray(v)?v.filter(x=>typeof x==='string'):[])}catch{return new Set()}})();
const unreadThreadIds=(()=>{try{const v=JSON.parse(lsGet(UNREAD_THREADS_STORAGE_KEY,'[]'));return new Set(Array.isArray(v)?v.filter(x=>typeof x==='string'):[])}catch{return new Set()}})();
const MAX_UNREAD_THREADS=500;
const RECENT_THREADS_DEFAULT_LIMIT=5;
const RECENT_THREADS_MAX_LIMIT=20;
let showingArchived=false;
let recentThreadsExpanded=false;
let pinnedSectionId=null;
const pinningThreadIds=new Set();
const customThreadTitles=lsJsonObj(THREAD_TITLES_STORAGE_KEY);
const isPinnedSection=section=>Boolean(section&&((pinnedSectionId&&section.id===pinnedSectionId)||String(section.name||'').trim().toLowerCase()==='pinned'));
const isThreadPinned=thread=>Boolean(thread&&(isPinnedSection(thread.section)||pinnedThreadIds.has(thread.id)));
function savePinnedThreads(){lsSet(PINNED_THREADS_STORAGE_KEY,JSON.stringify([...pinnedThreadIds]))}
function saveUnreadThreads(){
  while(unreadThreadIds.size>MAX_UNREAD_THREADS)unreadThreadIds.delete(unreadThreadIds.values().next().value);
  lsSet(UNREAD_THREADS_STORAGE_KEY,JSON.stringify([...unreadThreadIds]));
}
function saveCustomThreadTitles(){lsSet(THREAD_TITLES_STORAGE_KEY,JSON.stringify(customThreadTitles))}
async function refreshSections(){
  try{
    const res=await rpc('threadSection/list',{limit:100});
    const list=Array.isArray(res?.data)?res.data:[];
    const found=list.find(sec=>String(sec?.name||'').trim().toLowerCase()==='pinned');
    if(found?.id)pinnedSectionId=found.id;
    return list;
  }catch{return null}
}
async function ensurePinnedSection(){
  if(pinnedSectionId)return {id:pinnedSectionId,name:'Pinned'};
  const list=await refreshSections();
  if(pinnedSectionId)return {id:pinnedSectionId,name:'Pinned'};
  if(list===null)return null;
  const created=await rpc('threadSection/create',{name:'Pinned'});
  const sec=created?.section||created;
  if(sec?.id){pinnedSectionId=sec.id;return sec}
  return null;
}
async function togglePinnedThread(idOrThread){
  const id=typeof idOrThread==='string'?idOrThread:idOrThread?.id;
  if(!id||pinningThreadIds.has(id))return;
  const thread=state.threads.find(item=>item.id===id)||(state.active?.id===id?state.active:null)||(typeof idOrThread==='object'?idOrThread:null);
  if(showingArchived||thread?.archived)return;
  const currentlyPinned=thread?isThreadPinned(thread):pinnedThreadIds.has(id);
  const willPin=!currentlyPinned;
  const prevSection=thread?.section||null;
  const hadLocalPin=pinnedThreadIds.has(id);
  pinningThreadIds.add(id);
  try{
    if(willPin){
      const hadCachedPinnedId=Boolean(pinnedSectionId);
      let sec=await ensurePinnedSection();
      if(!sec?.id)throw new Error('Section API unavailable');
      try{
        await rpc('thread/section/move',{threadId:id,sectionId:sec.id});
      }catch(moveErr){
        if(hadCachedPinnedId&&/section.*(not found|missing|does not exist|unknown)|not found/i.test(String(moveErr?.message||''))){
          pinnedSectionId=null;
          sec=await ensurePinnedSection();
          if(!sec?.id)throw moveErr;
          await rpc('thread/section/move',{threadId:id,sectionId:sec.id});
        }else{
          throw moveErr;
        }
      }
      applyThreadSectionLocal(id,sec);
      toast(t('Pinned chat'));
    }else{
      if(isPinnedSection(prevSection)){
        await rpc('thread/section/move',{threadId:id,sectionId:null});
        applyThreadSectionLocal(id,null);
      }else{
        if(pinnedThreadIds.delete(id))savePinnedThreads();
        renderThreads();
      }
      toast(t('Unpinned chat'));
    }
  }catch(error){
    if(isUnsupportedParamError(error)||/unavailable|not available|method not found|unknown method/i.test(String(error?.message||''))){
      if(willPin)pinnedThreadIds.add(id);else pinnedThreadIds.delete(id);
      savePinnedThreads();
      renderThreads();
      toast(t(willPin?'Pinned chat':'Unpinned chat'));
    }else{
      if(thread)applyThreadSectionLocal(id,prevSection,{invalidatePoll:false});
      if(hadLocalPin){pinnedThreadIds.add(id);savePinnedThreads()}
      if(!error?.silentTransportSwitch)toast(error?.message?`${t('Could not update pin')}: ${error.message}`:t('Could not update pin'),4200);
    }
  }finally{
    pinningThreadIds.delete(id);
  }
}
function clearUnreadThread(id){if(!id||!unreadThreadIds.delete(id))return false;saveUnreadThreads();return true}
function toggleUnreadThread(id){
  if(!id)return false;
  const unread=unreadThreadIds.has(id);
  if(unread)unreadThreadIds.delete(id);
  else{unreadThreadIds.delete(id);unreadThreadIds.add(id)}
  saveUnreadThreads();
  renderThreads();
  toast(t(unread?'Marked as read':'Marked as unread'));
  return !unread;
}
function buildThreadUrl(threadId){
  const url=new URL(withBase('/'),location.origin);
  url.searchParams.set('thread',String(threadId));
  return url.toString();
}
const threadSearchState={query:'',matches:new Map(),loading:false,error:false,timer:0,controller:null};
const infoDialogRequestGate=createLatestRequestGate();
let infoDialogMode='';
let requestControlSeq=0;
let activeLongPressTimer=0;
const clearActiveLongPress=()=>{if(activeLongPressTimer){clearTimeout(activeLongPressTimer);activeLongPressTimer=0}};
let traceRenderTimer=0;
function scheduleTraceRender(){
  if(conversationView!=='trace'||traceRenderTimer)return;
  traceRenderTimer=setTimeout(()=>{traceRenderTimer=0;if(conversationView==='trace')renderTraceView()},180);
}
const sidebarActiveTurns=new Map();
const sidebarProjectExpansion=lsJsonObj(SIDEBAR_PROJECT_EXPANSION_KEY);
const ACTIVE_THREAD_SYNC_ACTIVE_MS=1200,ACTIVE_THREAD_SYNC_IDLE_MS=10000,THREAD_LIST_POLL_MS=15000,THREAD_FULL_REFRESH_MS=300000;
let activeThreadSyncTimer=null,activeThreadSyncGeneration=0,activeThreadSyncPromise=null,activeThreadSyncPromiseGeneration=-1,activeThreadSyncSignature='',threadListTimer=null,threadListInFlight=false,threadListSignature='';
const threadListState={cursor:null,hasMore:false,loadingMore:false,fullyLoaded:false,loadError:false,supportsStateDbOnly:true,generation:0,lastFullRefreshAt:0,startedDuringLoad:new Set(),seenCursors:new Set(),errorBackoffMs:0,nextRetryAt:0};
const sidebarProjectLimits=new Map();

const icons = {
  chevron:fastIcon('chevronRight','activity-chevron'),
  terminal:fastIcon('terminal'),
  file:fastIcon('file'),
  search:fastIcon('search'),
  tool:fastIcon('wrench'),
  check:fastIcon('check'),
};
hydrateCodexIcons();
$('#emptyCodexMark').innerHTML=codexInterfaceMark('empty-codex-mark');
{const mMark=$('#mobileSidebarMark');if(mMark)mMark.innerHTML=codexInterfaceMark('mobile-sidebar-mark');}

const WS_CONNECT_TIMEOUT_MS=5000;
const WS_RPC_TIMEOUT_MS=30000;
function transportSwitchError(){const error=new Error('Bridge transport changed');error.silentTransportSwitch=true;return error}
function clearWsFallbackTimer(){clearTimeout(state.wsFallbackTimer);state.wsFallbackTimer=null}
function rejectWebSocketPending(){for(const pending of state.pending.values()){clearTimeout(pending.timer);pending.reject(transportSwitchError())}state.pending.clear()}
async function postBridge(path,payload){const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),cache:'no-store'}),data=await response.json().catch(()=>({}));if(!response.ok)throw createBridgeError(data.error||'Codex bridge request failed',data.code);return data}
const DRAFT_PREFIX='codex-webui-draft:';
const MAX_DRAFTS=30;
const MAX_DRAFT_CHARS=50000;
let draftSaveTimer=0;
let lastWsActivityAt=Date.now();
let wsProbeTimer=0;
let wsUpgradeTimer=0;
let wsStableTimer=0;
let wsUpgradeAttempts=0;
let wsUpgradeSocket=null;
let reviewPanelDirty=false;
const streamMarkdownCache=new WeakMap();
function draftKey(threadId=state.active?.id){return DRAFT_PREFIX+(threadId||'__new__')}
function saveComposerDraft(threadId=state.active?.id){
  clearTimeout(draftSaveTimer);draftSaveTimer=0;
  const input=$('#prompt');if(!input)return;
  const key=draftKey(threadId);
  const text=input.value;
  if(!text.trim()&&!state.composerMentions.length&&!state.composerAttachments.length){lsRemove(key);return}
  const payload=JSON.stringify({text:text.slice(0,MAX_DRAFT_CHARS),mentions:state.composerMentions.slice(0,20),attachments:state.composerAttachments.slice(0,20),ts:Date.now()});
  if(payload.length>MAX_DRAFT_CHARS*2)return;
  if(!lsSet(key,payload))return;
  try{
    const keys=[];
    for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&k.startsWith(DRAFT_PREFIX))keys.push(k)}
    if(keys.length>MAX_DRAFTS){
      keys.sort((a,b)=>{
        try{return (JSON.parse(localStorage.getItem(a)||'{}').ts||0)-(JSON.parse(localStorage.getItem(b)||'{}').ts||0)}catch{return 0}
      });
      for(const old of keys.slice(0,keys.length-MAX_DRAFTS))localStorage.removeItem(old);
    }
  }catch{}
}
function scheduleDraftSave(){clearTimeout(draftSaveTimer);draftSaveTimer=setTimeout(()=>saveComposerDraft(),250)}
function restoreComposerDraft(threadId=state.active?.id){
  const input=$('#prompt');if(!input||input.value.trim()||state.composerAttachments.length)return;
  try{
    const raw=lsGet(draftKey(threadId));if(!raw)return;
    const saved=JSON.parse(raw);
    if(typeof saved?.text==='string'&&saved.text.length)input.value=saved.text;
    state.composerMentions=Array.isArray(saved?.mentions)?saved.mentions:[];
    state.composerAttachments=Array.isArray(saved?.attachments)?saved.attachments.filter(a=>a&&typeof a.path==='string'&&typeof a.name==='string'):[];
    pruneRemovedMentions();
    renderContextTray();
    resizePrompt();
  }catch{}
}
function restoreComposerAttachments(threadId=state.active?.id){
  const input=$('#prompt');
  if(!input||input.value.trim()||state.composerAttachments.length||!threadId)return;
  try{
    const raw=lsGet(draftKey(threadId));if(!raw)return;
    const saved=JSON.parse(raw);
    const list=Array.isArray(saved?.attachments)?saved.attachments.filter(a=>a&&typeof a.path==='string'&&typeof a.name==='string'):[];
    if(!list.length)return;
    state.composerAttachments=list;
  }catch{}
}
function clearComposerDraft(threadId){lsRemove(draftKey(threadId))}
function cancelWsUpgradeProbe(){
  clearTimeout(wsUpgradeTimer);wsUpgradeTimer=0;
  clearTimeout(wsStableTimer);wsStableTimer=0;
  if(wsUpgradeSocket){
    wsUpgradeSocket.onopen=wsUpgradeSocket.onmessage=wsUpgradeSocket.onerror=wsUpgradeSocket.onclose=null;
    try{wsUpgradeSocket.close()}catch{}
    wsUpgradeSocket=null;
  }
}
function scheduleWsUpgradeProbe(immediate=false){
  if(state.transport!=='sse'||document.visibilityState==='hidden'||navigator.onLine===false)return;
  if(wsUpgradeSocket||(!immediate&&wsUpgradeAttempts>=5))return;
  clearTimeout(wsUpgradeTimer);
  const delay=immediate?1500:Math.min(120000,30000*Math.pow(2,wsUpgradeAttempts));
  wsUpgradeTimer=setTimeout(()=>{
    wsUpgradeTimer=0;
    if(state.transport!=='sse'||document.visibilityState==='hidden'||navigator.onLine===false||wsUpgradeSocket)return;
    wsUpgradeAttempts++;
    const proto=location.protocol==='https:'?'wss:':'ws:';
    let sock;
    try{sock=new WebSocket(`${proto}//${location.host}${withBase('/ws')}`)}catch{scheduleWsUpgradeProbe();return}
    wsUpgradeSocket=sock;
    const failTimer=setTimeout(()=>cleanupProbe(true),4500);
    const cleanupProbe=(retry)=>{
      clearTimeout(failTimer);
      if(wsUpgradeSocket===sock)wsUpgradeSocket=null;
      sock.onopen=sock.onmessage=sock.onerror=sock.onclose=null;
      try{sock.close()}catch{}
      if(retry)scheduleWsUpgradeProbe();
    };
    sock.onerror=()=>cleanupProbe(true);
    sock.onclose=()=>cleanupProbe(true);
    sock.onmessage=event=>{
      let message;
      try{message=JSON.parse(event.data)}catch{cleanupProbe(true);return}
      if(message?.type!=='bridge/status')return;
      clearTimeout(failTimer);
      if(wsUpgradeSocket===sock)wsUpgradeSocket=null;
      // Promote verified probe WS cleanly over SSE; reset backoff only once WS stays healthy.
      cancelSseReconnect();
      sseReconnectAttempts=0;
      const sse=state.events;state.events=null;
      if(sse){sse.onopen=sse.onmessage=sse.onerror=null;try{sse.close()}catch{}}
      clearTimeout(wsStableTimer);
      state.transport='ws';state.ws=sock;lastWsActivityAt=Date.now();
      wsStableTimer=setTimeout(()=>{wsStableTimer=0;if(state.ws===sock&&state.transport==='ws')wsUpgradeAttempts=0},15000);
      sock.onopen=()=>{};
      sock.onmessage=ev=>{
        if(state.ws!==sock)return;
        lastWsActivityAt=Date.now();clearTimeout(wsProbeTimer);
        let msg;try{msg=JSON.parse(ev.data)}catch{fallbackToSse(sock);return}
        try{handle(msg)}catch(err){console.error('[codex-webui] bridge handler error',err)}
      };
      sock.onerror=()=>fallbackToSse(sock);
      sock.onclose=()=>fallbackToSse(sock);
      handle(message);
    };
  },delay);
}
function probeAndRecoverConnection({resetAttempts=false}={}){
  if(navigator.onLine===false){cancelWsUpgradeProbe();setStatus('error','You are offline');return}
  if(state.transport==='ws'){
    const ws=state.ws;
    if(!ws||ws.readyState>=WebSocket.CLOSING){state.ws=null;connect();return}
    if(ws.readyState===WebSocket.OPEN){
      const marker=lastWsActivityAt;
      try{ws.send(JSON.stringify({type:'ping'}))}catch{fallbackToSse(ws);return}
      clearTimeout(wsProbeTimer);
      wsProbeTimer=setTimeout(()=>{
        if(state.ws===ws&&lastWsActivityAt===marker){
          ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;
          try{ws.close()}catch{}
          state.ws=null;state.connected=false;connect();
        }
      },3500);
    }
  }else if(state.transport==='sse'){
    if(state.events?.readyState===EventSource.CLOSED){
      sseReconnectAttempts=0;
      reconnectSseNow();
    }else if(resetAttempts){
      wsUpgradeAttempts=0;
      scheduleWsUpgradeProbe(true);
    }else{
      scheduleWsUpgradeProbe(false);
    }
  }
  for(const ts of Object.values(terminalStates)){
    if(terminalIsVisible(ts)&&(!ts.ws||ts.ws.readyState>=WebSocket.CLOSING)){ts.reconnectAttempts=0;connectTerminal(ts)}
  }
}
let sseReconnectTimer=0,sseReconnectAttempts=0;
function cancelSseReconnect(){
  if(sseReconnectTimer){clearTimeout(sseReconnectTimer);sseReconnectTimer=0}
}
function scheduleSseReconnect(){
  if(navigator.onLine===false||sseReconnectTimer)return;
  const delay=Math.min(15000,1000*Math.pow(2,Math.min(sseReconnectAttempts,4)));
  sseReconnectAttempts+=1;
  sseReconnectTimer=setTimeout(()=>{
    sseReconnectTimer=0;
    if(navigator.onLine!==false&&state.transport==='sse'&&(!state.events||state.events.readyState===EventSource.CLOSED))reconnectSseNow();
  },delay);
}
function reconnectSseNow(){
  if(navigator.onLine===false)return;
  cancelSseReconnect();
  if(state.events){state.events.onopen=state.events.onmessage=state.events.onerror=null;try{state.events.close()}catch{}state.events=null}
  connectSse();
}
function connectSse(){
  if(state.events)return;
  state.transport='sse';state.connected=false;setStatus('connecting','Connecting to Codex');syncTurnWorkingIndicator();
  const events=new EventSource(withBase('/api/events'));state.events=events;
  events.onopen=()=>{sseReconnectAttempts=0};
  events.onmessage=event=>{lastWsActivityAt=Date.now();try{handle(JSON.parse(event.data))}catch(error){console.error('[codex-webui] SSE message error',error)}};
  events.onerror=()=>{
    if(state.events!==events)return;
    state.connected=false;
    if(events.readyState===EventSource.CLOSED){
      setStatus('error','Connection lost — reconnecting…');
      state.events=null;
      scheduleSseReconnect();
    }else{setStatus('connecting','Connecting to Codex')}
    syncTurnWorkingIndicator();
  };
  scheduleWsUpgradeProbe(false);
}
function fallbackToSse(ws){
  if(state.transport==='sse'||(ws&&state.ws!==ws))return;
  cancelWsUpgradeProbe();
  clearWsFallbackTimer();rejectWebSocketPending();state.connected=false;
  if(ws){ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;try{ws.close()}catch{}}
  state.ws=null;connectSse();
}
function connect(bridge){
  if(state.transport==='sse'||state.ws)return;
  const proto=location.protocol==='https:'?'wss:':'ws:';
  let ws;
  try{ws=bridge?.socket??new WebSocket(`${proto}//${location.host}${withBase('/ws')}`)}catch{fallbackToSse();return}
  state.transport='ws';state.ws=ws;
  const fallback=()=>fallbackToSse(ws);
  state.wsFallbackTimer=setTimeout(fallback,WS_CONNECT_TIMEOUT_MS);
  ws.onopen=()=>{if(state.ws===ws)setStatus('connecting','Connecting to Codex')};
  ws.onmessage=(event)=>{
    if(state.ws!==ws)return;
    lastWsActivityAt=Date.now();
    clearTimeout(wsProbeTimer);
    let message;
    try{message=JSON.parse(event.data)}catch{fallback();return}
    clearWsFallbackTimer();
    try{handle(message)}catch(error){console.error('[codex-webui] bridge handler error',error)}
  };
  ws.onerror=fallback;ws.onclose=fallback;
  if(ws.readyState>=WebSocket.CLOSING){fallback();return}
  for(const event of bridge?.pending??[])ws.onmessage?.(event);
}
function rpc(method,params={}){
  const id=state.rpcId++;
  if(state.transport==='sse')return postBridge(withBase('/api/rpc'),{id,method,params}).then(message=>{if(message.type!=='rpc/result')throw createBridgeError(message.error||'Codex bridge request failed',message.code);return message.result});
  if(state.ws?.readyState===WebSocket.OPEN){
    try{
      state.ws.send(JSON.stringify({type:'rpc',id,method,params}));
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{
          if(state.pending.delete(id))reject(createBridgeError(`Codex request timed out: ${method}`));
        },WS_RPC_TIMEOUT_MS);
        state.pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});
      });
    }catch{fallbackToSse(state.ws);return Promise.reject(transportSwitchError())}
  }
  return Promise.reject(transportSwitchError());
}
function respondToCodex(requestId,result,error){
  if(state.transport==='sse')return postBridge(withBase('/api/codex/respond'),{requestId,result,error});
  if(state.ws?.readyState===WebSocket.OPEN){try{state.ws.send(JSON.stringify(error?{type:'codex/error',requestId,error}:{type:'codex/response',requestId,result}));return Promise.resolve()}catch{fallbackToSse(state.ws);return Promise.reject(transportSwitchError())}}
  return Promise.reject(transportSwitchError());
}
function handle(message){
  if(message.type==='bridge/status'){
    if(message.status==='connected'){
      const shouldLoad=!state.connected;
      state.connected=true;
      setStatus('connected','Codex connected');
      if(shouldLoad){
        syncTurnWorkingIndicator();
        loadInitial();
        if(state.active){void subscribeToLoadedThread(state.active);scheduleActiveThreadSync(0)}
      }
    }else{
      state.connected=false;
      invalidateCapabilityCatalogs();
      const clearedThreads=[...pendingThreadApprovals];
      for(const [reqId,entry] of state.requestCards){entry.card?.remove?.();finishRequestCard(reqId,entry.group,entry.itemId)}
      state.requestCards.clear();
      pendingThreadApprovals.clear();
      for(const tid of clearedThreads)syncThreadWorkingRows(tid,state.threads.find(x=>x.id===tid)?.status);
      setStatus('connecting','Connecting to Codex');
      syncTurnWorkingIndicator();
    }
    return;
  }
  if(message.type==='rpc/result'||message.type==='rpc/error'){
    const p=state.pending.get(message.id);if(!p)return;state.pending.delete(message.id);
    message.type==='rpc/result'?p.resolve(message.result):p.reject(createBridgeError(message.error,message.code));return;
  }
  if(message.type==='codex/notification') onNotification(message.payload?.method,message.payload?.params||{});
  if(message.type==='codex/request') onServerRequest(message.payload);
}
function setStatus(kind,text){
  const hint=$('#bridgeStatus');
  if(kind==='connecting'){
    if(hint.getAttribute('aria-busy')!=='true')beginPending(hint);
  }else endPending(hint);
  hint.textContent=kind==='connected'?'':t(text||kind);
  $('#statusDot').className='status-dot'+(kind==='connected'?' connected':kind==='error'?' error':'');
  $('#statusText').textContent=t(text||kind);
}
async function fetchModelCatalog(){
  const collected=[],seenCursors=new Set();
  let cursor=null,pages=0;
  do{
    const params={limit:200};
    if(cursor)params.cursor=cursor;
    const result=await rpc('model/list',params);
    const rows=Array.isArray(result?.data)?result.data:[];
    collected.push(...rows);
    const next=result?.nextCursor||null;
    if(next&&seenCursors.has(next))break;
    if(next)seenCursors.add(next);
    cursor=next;
    pages++;
  }while(cursor&&pages<20);
  return filterAppModels(collected);
}
async function refreshConfigDefaults(refresh=false){
  try{
    const response=await fetch(withBase(`/api/config${refresh?'?refresh=1':''}`),{cache:'no-store'});
    if(!response.ok)return;
    const data=await response.json();
    if(data&&typeof data==='object'){
      state.config={
        ...state.config,
        defaultModel:'defaultModel' in data ? (data.defaultModel ?? null) : state.config.defaultModel,
        defaultEffort:'defaultEffort' in data ? (data.defaultEffort ?? null) : state.config.defaultEffort,
      };
    }
  }catch{/* Optional endpoint fallback for mocked browser tests. */}
}
async function reloadModels(refreshConfig=true){
  const requestId=modelReloadRequestGate.next();
  const modelButton=$('#modelButton');
  const finishModels=beginPending(modelButton);
  if(!state.models.length)$('#modelLabel').textContent=t('Loading models…');
  try{
    const [models]=await Promise.all([fetchModelCatalog(),refreshConfigDefaults(refreshConfig)]);
    if(!modelReloadRequestGate.isCurrent(requestId))return;
    state.models=models;
    state.modelLoadError=false;
    renderModels();
  }catch(error){
    if(!modelReloadRequestGate.isCurrent(requestId))return;
    if(!error?.silentTransportSwitch){
      state.modelLoadError=true;
      if(!state.models.length)syncModelLabel();
      if(!$('#modelMenu').hidden)modelMenuView==='models'?renderModelSubmenu():renderModelMenuMain();
    }
    throw error;
  }finally{
    if(modelReloadRequestGate.isCurrent(requestId)){
      finishModels();
      if(!state.models.length)syncModelLabel();
    }
  }
}
async function loadInitial(refreshAccount=false){
  loadAccount(refreshAccount);
  const urlThreadId=new URLSearchParams(location.search).get('thread')?.trim()||'';
  const remembered=urlThreadId||lsGet(ACTIVE_THREAD_STORAGE_KEY);
  const restore=!state.active&&remembered?openThread(remembered):null;
  const list=$('#threadList');
  const finishList=beginPending(list);
  try{
    await Promise.all([
      restore,
      loadAllThreads({reset:true,onFirstPage:finishList}).catch(error=>{
        const placeholder=list.querySelector('.startup-pending');
        if(placeholder&&!error?.silentTransportSwitch){
          placeholder.classList.remove('startup-pending');
          const msg=document.createElement('div');
          msg.textContent=t('Could not load chats');
          const retry=document.createElement('button');
          retry.type='button';
          retry.className='thread-list-more-btn';
          retry.textContent=t('Retry loading chats');
          retry.onclick=()=>loadInitial();
          placeholder.replaceChildren(msg,retry);
        }
        throw error;
      }).finally(finishList),
      reloadModels(false),
      loadPermissionProfiles(),
      refreshSections()
    ]);
  }catch(e){if(!e?.silentTransportSwitch)toast(e.message);}
}
async function loadAccount(refresh=false){
  const requestId=accountRequestGate.next();
  accountUsageRequestGate.next();
  clearTimeout(accountUsageRefreshTimer);
  accountUsage=null;
  renderAccountUsage();
  try{const response=await fetch(withBase(`/api/account${refresh?'?refresh=1':''}`),{cache:'no-store'}),account=await response.json();if(!response.ok)throw new Error(account.error||'Cannot load account');if(!accountRequestGate.isCurrent(requestId))return;accountLoaded=true;renderAccount(account);loadAccountUsage()}catch{if(accountRequestGate.isCurrent(requestId)){accountLoaded=true;renderAccount({displayName:null,avatarUrl:null,planType:null,initials:'?'})}}
}
async function loadAccountUsage(){
  if(!state.connected||state.account?.type!=='chatgpt')return;
  const requestId=accountUsageRequestGate.next();
  try{
    const usage=await rpc('account/rateLimits/read');
    if(!accountUsageRequestGate.isCurrent(requestId)||state.account?.type!=='chatgpt')return;
    accountUsage=usage?.rateLimitsByLimitId?.codex??usage?.rateLimits;
    renderAccountUsage();
  }catch{/* Usage may be unavailable for this account or app-server version. */}
}
function scheduleAccountUsageRefresh(){
  clearTimeout(accountUsageRefreshTimer);
  accountUsageRefreshTimer=setTimeout(loadAccountUsage,500);
}
function renderAccountUsage(){
  const usage=$('#sidebarUsage');
  const windows=state.account?.type==='chatgpt'?[accountUsage?.primary,accountUsage?.secondary]:[];
  const fmt=new Intl.NumberFormat(document.documentElement.lang,{style:'percent',maximumFractionDigits:1});
  let hasUsage=false;
  const rows=[];
  for(const row of usage.children){
    const window=windows.find(item=>item?.windowDurationMins===Number(row.dataset.duration));
    row.hidden=!Number.isFinite(window?.usedPercent);
    if(row.hidden)continue;
    hasUsage=true;
    const remaining=Math.max(0,Math.min(100,100-window.usedPercent));
    const value=fmt.format(remaining/100);
    row.querySelector('.sidebar-usage-value').textContent=value;
    row.title=t('{window}: {percent} remaining',{window:t(row.dataset.label),percent:value});
    rows.push({label:row.dataset.label,remaining,value});
  }
  usage.hidden=!hasUsage;
  const settingsUsage=$('#settingsAccountUsage');
  if(settingsUsage){
    settingsUsage.replaceChildren();
    if(!rows.length){
      const empty=document.createElement('div');
      empty.className='settings-usage-empty';
      empty.textContent=t('No usage data available yet');
      settingsUsage.append(empty);
    }else{
      const card=document.createElement('div');
      card.className='settings-usage-card';
      for(const item of rows){
        const r=document.createElement('div');r.className='settings-usage-row';
        const head=document.createElement('div');head.className='settings-usage-row-head';
        const st=document.createElement('strong');st.textContent=t(item.label);
        const val=document.createElement('span');val.textContent=t('Remaining {value}',{value:item.value});
        head.append(st,val);
        const bar=document.createElement('div');bar.className='settings-usage-bar';
        bar.setAttribute('role','progressbar');
        bar.setAttribute('aria-valuemin','0');
        bar.setAttribute('aria-valuemax','100');
        bar.setAttribute('aria-valuenow',String(Math.round(item.remaining)));
        bar.setAttribute('aria-label',t(item.label));
        const fill=document.createElement('div');fill.className='settings-usage-fill';
        fill.style.width=`${item.remaining}%`;
        bar.append(fill);
        r.append(head,bar);
        card.append(r);
      }
      settingsUsage.append(card);
    }
  }
}
function renderAccount(account){
  state.account=account;
  const displayName=account?.displayName?.trim()||t('Settings'),initials=account?.initials?.trim()||'?',type=account?.type||'unknown',plan=account?.planType?`${account.planType.charAt(0).toUpperCase()}${account.planType.slice(1)} plan`:type==='apiKey'?t('API key mode'):type==='amazonBedrock'?'Amazon Bedrock':'';
  const profileMenuAvailable=type==='chatgpt';
  $('#accountName').textContent=displayName;$('#accountMenuName').textContent=displayName;$('#settingsAccountName').textContent=displayName;$('#accountFooterMeta').textContent='';$('#accountMenuSubtitle').textContent=plan;$('#settingsAccountMeta').textContent=plan||t('Codex account');
  $('#accountButton').setAttribute('aria-label',profileMenuAvailable?'Open profile menu':'Open settings');
  const avatarUrl=profileMenuAvailable&&typeof account?.avatarUrl==='string'&&account.avatarUrl.startsWith('/api/account/avatar')?withBase(account.avatarUrl):'',profileAvatars=[$('#accountMenuAvatar'),$('#settingsAccountAvatar')],footerAvatar=$('#accountAvatar'),profileAvatarClass=avatar=>`account-avatar${avatar.id==='accountMenuAvatar'?' account-menu-avatar':''}`;for(const avatar of profileAvatars){avatar.dataset.imageUrl=avatarUrl;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}
  if(profileMenuAvailable){footerAvatar.dataset.imageUrl=avatarUrl;footerAvatar.className='account-avatar account-initials';footerAvatar.textContent=initials;profileAvatars.unshift(footerAvatar)}else{footerAvatar.dataset.imageUrl='';footerAvatar.className='account-avatar account-settings-icon';footerAvatar.innerHTML=codexIcon('wrench')}
  if(avatarUrl){const cachedAvatar=avatarUrl;const image=new Image;image.alt='';image.src=cachedAvatar;image.onload=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=profileAvatarClass(avatar);avatar.replaceChildren(image.cloneNode())}};image.onerror=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}}}
  if(!profileMenuAvailable)toggleAccountMenu(false);
  const apiMode=!profileMenuAvailable;$('#accountProfile').hidden=apiMode;$('#accountUsage').hidden=apiMode;$('#accountLogout').hidden=apiMode;
  const accountSettingsPage=$('[data-settings-page="profile"]');if(accountSettingsPage){accountSettingsPage.dataset.settingsAvailable=String(!apiMode);if(apiMode&&accountSettingsPage.classList.contains('active'))setSettingsPage('general-settings');filterSettingsNavigation($('#settingsSearch')?.value||'')}
  syncPermissionSettings();syncPermissionControl();
}
function toggleAccountMenu(force){const menu=$('#accountMenu'),open=force??menu.hidden;menu.hidden=!open;$('#accountButton').setAttribute('aria-expanded',String(open))}
const settingsPageAliases={general:'general-settings',account:'profile',keyboard:'keyboard-shortcuts'};
const settingsPages={
  'general-settings':{title:'General'},appearance:{title:'Appearance',rows:[['Theme','System'],['Language','System default'],['Interface scale','Default']]},agent:{title:'Configuration'},profile:{title:'Profile'},'keyboard-shortcuts':{title:'Keyboard shortcuts'},
  'plugins-settings':{title:'Plugins',rows:[['Installed plugins','None'],['Plugin sources','Not configured']]},'skills-settings':{title:'Skills',rows:[['Installed skills','Not configured']]},'browser-use':{title:'Browser',rows:[['Browser access','Not configured'],['Network access','Inherited from permissions']]},'computer-use':{title:'Computer use',rows:[['Computer use','Not configured']]},
  connections:{title:'Connections',rows:[['Connected services','None']]},'cloud-settings':{title:'Cloud preferences',rows:[['Diff view','Unified'],['Branch format','Default']]},'cloud-environments':{title:'Cloud environments',rows:[['Environments','None']]},'code-review':{title:'Code review',rows:[['Review instructions','Not configured']]},'git-settings':{title:'Git',rows:[['Git integration','System default']]},'hooks-settings':{title:'Hooks',rows:[['Configured hooks','None']]},worktrees:{title:'Worktrees',rows:[['Worktree behavior','Default']]},'data-controls':{title:'Archived chats',rows:[['Archived chats','None']]},
};
function normalizeSettingsPage(page='general-settings'){const candidate=settingsPageAliases[page]||page;return settingsPages[candidate]?candidate:'general-settings'}
function settingsRoutePage(pathname=location.pathname){const stripped=WEBUI_BASE&&pathname.startsWith(WEBUI_BASE+'/')?pathname.slice(WEBUI_BASE.length):pathname;const match=stripped.match(/^\/settings(?:\/([^/]+))?\/?$/);return match?normalizeSettingsPage(match[1]||'general-settings'):null}
function renderSettingsPlaceholder(page){
  const definition=settingsPages[page],title=$('#settingsPlaceholderTitle'),description=$('#settingsPlaceholderDescription'),rows=$('#settingsPlaceholderRows');
  title.textContent=t(definition.title);description.hidden=true;description.textContent='';rows.replaceChildren();
  for(const [label,value,raw,labelRaw] of settingsPlaceholderRows(page)){
    const row=document.createElement('div');row.className='settings-row settings-readonly-row';
    const copy=document.createElement('span'),strong=document.createElement('strong'),status=document.createElement('span');
    if(labelRaw)strong.setAttribute('data-i18n-ignore','');
    strong.textContent=labelRaw?String(label):t(label);
    copy.append(strong);
    if(raw)status.setAttribute('data-i18n-ignore','');
    status.textContent=raw?String(value):t(value);
    row.append(copy,status);rows.append(row);
  }
  if(page==='data-controls'){
    const wrap=document.createElement('div');wrap.className='settings-action-row';
    const btn=document.createElement('button');btn.type='button';btn.className='settings-action-btn';
    btn.innerHTML=`${fastIcon(showingArchived?'archiveRestore':'archive')}<span>${escapeHtml(t(showingArchived?'Back to active chats':'Open archived chats'))}</span>`;
    btn.onclick=()=>{closeSettings();void toggleArchivedChatsView()};
    wrap.append(btn);
    rows.append(wrap);
  }
}
const THEME_STORAGE_KEY='codex-webui-theme';
function getThemePreference(){const saved=lsGet(THEME_STORAGE_KEY,'system');return saved==='light'||saved==='dark'?saved:'system'}
function isEffectiveDarkTheme(){const pref=getThemePreference();if(pref==='dark')return true;if(pref==='light')return false;return matchMedia('(prefers-color-scheme:dark)').matches}
function applyThemePreference(pref,{persist=false}={}){
  const mode=pref==='light'||pref==='dark'?pref:'system';
  if(persist)lsSet(THEME_STORAGE_KEY,mode);
  const root=document.documentElement;
  if(mode==='system')delete root.dataset.theme;
  else root.dataset.theme=mode;
  const metas=document.querySelectorAll('meta[name="theme-color"]');
  if(mode==='system'){
    if(metas[0]){metas[0].content='#ffffff';metas[0].setAttribute('media','(prefers-color-scheme: light)')}
    if(metas[1]){metas[1].content='#181818';metas[1].setAttribute('media','(prefers-color-scheme: dark)')}
  }else{
    const color=mode==='dark'?'#181818':'#ffffff';
    for(const m of metas){m.content=color;m.removeAttribute('media')}
  }
  const select=$('#themeSelect');
  if(select)select.value=mode;
  const nextTerminalTheme=terminalTheme();
  for(const ts of Object.values(terminalStates))if(ts.term)ts.term.options.theme=nextTerminalTheme;
  if($('#settingsDialog')?.open&&$('#settingsContent')?.dataset.page==='appearance')renderSettingsPlaceholder('appearance');
}
function settingsPlaceholderRows(page){
  if(page==='appearance'){const pref=getThemePreference();const themeLabel=pref==='light'?'Light':pref==='dark'?'Dark':'System default';return[['Theme',themeLabel,false],['Language',i18n.preference==='zh-CN'?'简体中文':i18n.preference==='en'?'English':t('System default'),true],['Interface scale','Default',false]]}
  if(page==='agent')return[['Model',modelDisplay(selectedModel()),true],['Reasoning effort',state.modelHasEffortOptions?reasoningLabel(state.selectedEffort||$('#effortSelect').value):t('Fixed reasoning effort'),true],['Approval',selectedPermission().kind==='profile'?selectedPermission().label:t(selectedPermission().label),true],['Web search','Automatic',false]];
  if(page==='skills-settings'){
    const cwdKey=normalizePathKey(currentComposerCwd());
    if(skillsCatalog.cwd!==cwdKey||!skillsCatalog.items.length){
      const msg=skillsCatalog.promise?'Loading skills…':(skillsCatalog.error?skillsCatalog.error:(skillsCatalog.fetchedAt?'None':'Not loaded yet'));
      return[['Installed skills',msg,Boolean(skillsCatalog.error&&!skillsCatalog.promise)]];
    }
    return skillsCatalog.items.slice(0,40).map(s=>[s.displayName||s.name,s.enabled?skillScopeLabel(s.scope,s.pluginId):'Disabled',false,true]);
  }
  if(page==='plugins-settings'){
    const cwdKey=normalizePathKey(currentComposerCwd());
    const rows=[];
    if(pluginsCatalog.cwd===cwdKey){
      for(const p of pluginsCatalog.items)rows.push([p.displayName||p.name,p.enabled?(p.version?`v${p.version}`:'Enabled'):'Disabled',Boolean(p.enabled&&p.version),true]);
      for(const a of pluginsCatalog.apps)rows.push([a.name,a.callable?'Connected':(a.enabled?'Enabled':'Disabled'),false,true]);
    }
    if(!rows.length){
      const msg=pluginsCatalog.promise?'Loading plugins…':(pluginsCatalog.error?pluginsCatalog.error:(pluginsCatalog.fetchedAt?'None':'Not loaded yet'));
      return[['Installed plugins',msg,Boolean(pluginsCatalog.error&&!pluginsCatalog.promise)]];
    }
    return rows.slice(0,40);
  }
  return settingsPages[page]?.rows||[];
}
function setSettingsPage(page='general-settings',{updateRoute=true}={}){
  const previous=$('#settingsContent').dataset.page;
  const selected=normalizeSettingsPage(page),contentPage=['general-settings','profile','keyboard-shortcuts'].includes(selected)?selected:'placeholder';
  for(const button of document.querySelectorAll('[data-settings-page]'))button.classList.toggle('active',button.dataset.settingsPage===selected);
  for(const content of document.querySelectorAll('[data-settings-content]'))content.hidden=content.dataset.settingsContent!==contentPage;
  if(contentPage==='placeholder'){
    const p=selected==='skills-settings'?ensureSkillsCatalog():(selected==='plugins-settings'?ensurePluginsCatalog():null);
    renderSettingsPlaceholder(selected);
    if(p)void p.then(()=>{if($('#settingsDialog')?.open&&$('#settingsContent')?.dataset.page===selected)renderSettingsPlaceholder(selected)});
  }
  $('#settingsPageTitle').textContent=t(settingsPages[selected].title);$('#settingsContent').dataset.page=selected;if(previous!==selected)revealScene(document.querySelector(`[data-settings-content="${contentPage}"]`),'forward');$('#settingsContent')?.scrollTo({top:0});if(updateRoute&&settingsRoutePage())history.replaceState({...history.state,codexWebuiSettings:true},'',withBase(`/settings/${selected}`))
}
function filterSettingsNavigation(query=''){const normalized=query.trim().toLocaleLowerCase(),clear=$('#clearSettingsSearch'),isMobileNarrow=matchMedia('(max-width:480px)').matches;let visible=0;if(clear)clear.hidden=!normalized;for(const group of document.querySelectorAll('[data-settings-group]')){const groupIsStub=isMobileNarrow&&group.hasAttribute('data-settings-stub');let groupVisible=0;for(const button of group.querySelectorAll('[data-settings-page]')){const pageId=button.dataset.settingsPage||'',english=(settingsPages[pageId]?.title||'').toLocaleLowerCase(),available=button.dataset.settingsAvailable!=='false',stubHidden=groupIsStub||(isMobileNarrow&&button.hasAttribute('data-settings-stub')),matches=!normalized||button.textContent.toLocaleLowerCase().includes(normalized)||english.includes(normalized)||pageId.toLocaleLowerCase().includes(normalized);button.hidden=!available||stubHidden||!matches;if(!button.hidden){groupVisible++;visible++}}group.hidden=groupVisible===0}$('#settingsNavEmpty').hidden=visible!==0}
function clearSettingsSearch(){const input=$('#settingsSearch');input.value='';filterSettingsNavigation();input.focus()}
function showSettingsMobileNavigation(){const dialog=$('#settingsDialog');dialog.dataset.mobilePage='false';revealScene(dialog.querySelector('.settings-nav'),'back');if(!matchMedia('(max-width:480px)').matches)requestAnimationFrame(()=>$('#settingsSearch').focus())}
function syncSettingsResponsiveLayout(){const mobile=matchMedia('(max-width:480px)').matches;if(mobile===settingsMobileLayout)return;settingsMobileLayout=mobile;const dialog=$('#settingsDialog');if(dialog.open){dialog.dataset.mobilePage=String(mobile);filterSettingsNavigation($('#settingsSearch')?.value||'')}}
function hideSettings(){const dialog=$('#settingsDialog');if(dialog.open)dialog.close();document.body.classList.remove('settings-open')}
function closeSettings(){if(settingsRoutePage()){if(typeof history.state?.codexSettingsReturnPath==='string'){history.back();return}history.replaceState({},'',withBase('/'));hideSettings();return}hideSettings()}
$('#closeSettingsNav').onclick=closeSettings;for(const b of document.querySelectorAll('[data-close-settings]'))b.onclick=closeSettings;$('#settingsMobileBack').onclick=showSettingsMobileNavigation;for(const button of document.querySelectorAll('.settings-page .settings-mobile-back'))button.onclick=showSettingsMobileNavigation;$('#settingsSearch').oninput=event=>filterSettingsNavigation(event.currentTarget.value);$('#clearSettingsSearch').onclick=clearSettingsSearch;$('#settingsSearch').onkeydown=event=>{if(event.key==='Escape'&&event.currentTarget.value){event.preventDefault();clearSettingsSearch()}};addEventListener('resize',syncSettingsResponsiveLayout);addEventListener('popstate',()=>{const page=settingsRoutePage();if(page){showSettings(page,{updateRoute:false});return}hideSettings()});
function showSettings(page='general-settings',{updateRoute=true}={}){toggleAccountMenu(false);syncPermissionSettings();$('#settingsPermissionValue').textContent=t(selectedPermission().label);$('#settingsProjectValue').textContent=state.projectless?t('No project'):shortPath(state.active?.cwd||$('#projectPath').textContent);$('#settingsSearch').value='';filterSettingsNavigation();setSettingsPage(page,{updateRoute});const dialog=$('#settingsDialog'),mobile=matchMedia('(max-width:480px)').matches;settingsMobileLayout=mobile;dialog.dataset.mobilePage=String(mobile);if(!dialog.open)dialog.showModal();document.body.classList.add('settings-open');requestAnimationFrame(()=>{const target=mobile?dialog.querySelector('[data-settings-content]:not([hidden]) .settings-mobile-back'):document.querySelector('.settings-nav-back');target?.focus()})}
function openSettings(page='general-settings'){const selected=normalizeSettingsPage(page),current=settingsRoutePage();if(!current){history.pushState({codexWebuiSettings:true,codexSettingsReturnPath:location.pathname+location.search+location.hash},'',withBase(`/settings/${selected}`))}else if(current!==selected){history.replaceState({...history.state,codexWebuiSettings:true},'',withBase(`/settings/${selected}`))}showSettings(selected,{updateRoute:false})}
const reasoningLabels={none:'None',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'Extra High',max:'Max',ultra:'Ultra'};
function reasoningLabel(value){return t(reasoningLabels[value]||String(value||'Medium'))}
function modelDisplay(model,stripPrefix=false){
  const raw=model?.displayName||model?.model||state.selectedModel;
  if(!raw)return state.modelLoadError?t('Could not load models'):t('Select model');
  return normalizeModelDisplay(raw,stripPrefix)||raw;
}
function selectedModel(){return state.models.find(x=>x.model===state.selectedModel)||null}
function syncEffortSelect(efforts,selected,hasOptions){
  const effort=$('#effortSelect');
  effort.innerHTML='';
  if(hasOptions&&efforts.length){
    for(const value of efforts){const option=document.createElement('option');option.value=value;option.textContent=value;option.selected=value===selected;effort.append(option)}
  }else if(selected){
    const option=document.createElement('option');option.value=selected;option.textContent=selected;option.selected=true;effort.append(option);
  }
  effort.disabled=!hasOptions||!efforts.length;
}
function refreshOpenConfigSettings(){
  if($('#settingsDialog')?.open&&$('#settingsContent')?.dataset.page==='agent')renderSettingsPlaceholder('agent');
}
function syncSelectedModelFromContext(){
  const resolved=resolveEffectiveModelState({
    models:state.models,
    activeThread:state.active,
    savedModel:lsGet('codex-webui-model',''),
    savedEffortFor:id=>lsGet(`codex-webui-effort:${id}`,''),
    configDefaultModel:state.config.defaultModel||'',
    configDefaultEffort:state.config.defaultEffort||'',
  });
  state.selectedModel=resolved.model;
  state.selectedEffort=resolved.effort;
  state.modelHasEffortOptions=resolved.hasEffortOptions;
  state.modelMissingFromCatalog=resolved.missingFromCatalog;
  syncEffortSelect(resolved.efforts,resolved.effort,resolved.hasEffortOptions);
  syncModelLabel();
  refreshOpenConfigSettings();
  const menu=$('#modelMenu');
  if(!menu.hidden){
    if(modelMenuView==='models'){
      const list=menu.querySelector('.model-list');
      if(list)renderModelSubmenuList(list);
      else renderModelSubmenu();
    }else renderModelMenuMain();
  }
}
function renderModels(){
  syncSelectedModelFromContext();
  if($('#modelMenu').hidden)renderModelMenuMain();
}
function chooseModel(modelId,keepOpen=false){
  const previous=state.selectedEffort||$('#effortSelect').value;
  state.selectedModel=modelId;
  lsSet('codex-webui-model',modelId);
  if(state.active){
    const listed=state.threads.find(item=>item.id===state.active.id);
    state.active={...state.active,model:modelId};
    state.modelDirtyForThread=Boolean(!listed||listed.model!==modelId);
  }
  updateEfforts(previous);
  if(state.active){
    state.active.reasoningEffort=state.modelHasEffortOptions?state.selectedEffort:(selectedModel()?.defaultReasoningEffort||null);
  }
  syncModelLabel();
  refreshOpenConfigSettings();
  if(keepOpen)renderModelMenuMain();else closeModelMenu();
  toast(`Model: ${modelDisplay(selectedModel())}`);
}
function syncModelLabel(){
  const model=selectedModel();
  const label=modelDisplay(model,true);
  $('#modelLabel').textContent=label;
  $('#effortLabel').textContent=state.modelHasEffortOptions&&state.selectedEffort?reasoningLabel(state.selectedEffort):'';
  const trigger=$('#modelButton');
  const full=modelDisplay(model,false);
  const effortText=state.modelHasEffortOptions&&state.selectedEffort?` · ${reasoningLabel(state.selectedEffort)}`:'';
  trigger.title=`${full}${effortText}${state.modelMissingFromCatalog?` (${t('Not in current catalog')})`:''}`;
}
function updateEfforts(preferred){
  const model=selectedModel();
  const efforts=Array.isArray(model?.supportedReasoningEfforts)?model.supportedReasoningEfforts.map(item=>item?.reasoningEffort).filter(Boolean):[];
  const hasExplicitArray=Array.isArray(model?.supportedReasoningEfforts);
  const hasOptions=model?efforts.length>0:Boolean(preferred);
  const saved=state.selectedModel?lsGet(`codex-webui-effort:${state.selectedModel}`):'';
  let selected='';
  if(hasOptions&&efforts.length){
    selected=[saved,preferred,model?.defaultReasoningEffort,efforts[0]].find(value=>value&&efforts.includes(value))||efforts[0];
  }else if(hasExplicitArray){
    selected=model?.defaultReasoningEffort||'none';
  }else{
    selected=preferred||saved||'';
  }
  state.selectedEffort=selected;
  state.modelHasEffortOptions=hasOptions;
  state.modelMissingFromCatalog=Boolean(state.selectedModel&&state.models.length&&!model);
  syncEffortSelect(efforts,selected,hasOptions);
  $('#effortLabel').textContent=hasOptions&&selected?reasoningLabel(selected):'';
}
function contextUsageValue(tokenUsage){const contextWindow=Number(tokenUsage?.modelContextWindow),totalTokens=Number(tokenUsage?.last?.totalTokens);if(!Number.isFinite(contextWindow)||contextWindow<=0||!Number.isFinite(totalTokens)||totalTokens<0)return null;const usedTokens=Math.min(totalTokens,contextWindow),percent=usedTokens/contextWindow*100;return Number.isFinite(percent)?{percent,usedTokens,contextWindow,remainingTokens:Math.max(contextWindow-usedTokens,0)}:null}
const CODE_WRAP_STORAGE_KEY='codex-webui-code-wrap';
function isCodeWrapEnabled(){return lsGet(CODE_WRAP_STORAGE_KEY)==='true'}
function applyCodeWrapPreference(enabled,{persist=false}={}){
  const on=Boolean(enabled);
  if(persist)lsSet(CODE_WRAP_STORAGE_KEY,String(on));
  if(on)document.documentElement.dataset.codeWrap='true';
  else delete document.documentElement.dataset.codeWrap;
  for(const btn of document.querySelectorAll('[data-wrap-code]'))btn.setAttribute('aria-pressed',String(on));
}
function formatCompactTokens(n){
  const v=Number(n);
  if(!Number.isFinite(v)||v<=0)return'';
  if(v>=1e6)return `${(v/1e6).toFixed(v>=1e7?0:1)}M`;
  if(v>=1e3)return `${(v/1e3).toFixed(v>=1e5?0:1)}K`;
  return String(Math.round(v));
}
function normalizeEpochMs(value){
  if(typeof value==='string'){
    const trimmed=value.trim();
    if(!trimmed)return 0;
    if(/^\d+(?:\.\d+)?$/.test(trimmed)){
      const num=Number(trimmed);
      return Number.isFinite(num)&&num>0?(num<1e12?num*1000:num):0;
    }
    const parsed=Date.parse(trimmed);
    return Number.isFinite(parsed)&&parsed>0?parsed:0;
  }
  const num=Number(value);
  if(!Number.isFinite(num)||num<=0)return 0;
  return num<1e12?num*1000:num;
}
function localDateKey(ms){
  const d=new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
}
function pad2(n){return String(n).padStart(2,'0')}
function formatMessageTimestamp(raw){
  const ms=normalizeEpochMs(raw);
  if(!ms)return'';
  const d=new Date(ms),now=new Date();
  const hhmm=`${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if(d.getFullYear()===now.getFullYear()&&d.getMonth()===now.getMonth()&&d.getDate()===now.getDate())return hhmm;
  if(d.getFullYear()===now.getFullYear()){
    return i18n.locale==='zh-CN'
      ?`${d.getMonth()+1}月${d.getDate()}日 ${hhmm}`
      :`${d.toLocaleString('en-US',{month:'short'})} ${d.getDate()}, ${hhmm}`;
  }
  return i18n.locale==='zh-CN'
    ?`${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日 ${hhmm}`
    :`${d.toLocaleString('en-US',{month:'short'})} ${d.getDate()}, ${d.getFullYear()} ${hhmm}`;
}
function formatFullTimestamp(raw){
  const ms=normalizeEpochMs(raw);
  if(!ms)return'';
  const d=new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function formatDayHeading(raw){
  const ms=normalizeEpochMs(raw);
  if(!ms)return'';
  const d=new Date(ms),now=new Date();
  const todayStart=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
  const msgDayStart=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
  const diffDays=Math.round((todayStart-msgDayStart)/86400000);
  if(diffDays===0)return t('Today');
  if(diffDays===1)return t('Yesterday');
  if(d.getFullYear()===now.getFullYear()){
    return i18n.locale==='zh-CN'
      ?`${d.getMonth()+1}月${d.getDate()}日`
      :`${d.toLocaleString('en-US',{month:'short'})} ${d.getDate()}`;
  }
  return i18n.locale==='zh-CN'
    ?`${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日`
    :`${d.toLocaleString('en-US',{month:'short'})} ${d.getDate()}, ${d.getFullYear()}`;
}
function countTurnSteps(turnId){
  if(!turnId)return 0;
  const map=state.activityItems.get(turnId);
  if(!map)return 0;
  let count=0;
  for(const item of map.values()){
    if(item&&item.type!=='reasoning'&&item.type!=='plan'&&item.type!=='contextCompaction')count++;
  }
  return count;
}
function countConversationSteps(){
  let total=0;
  for(const turnId of state.activityItems.keys())total+=countTurnSteps(turnId);
  return total;
}
function stampMessageTime(el,rawMs,synthetic=false){
  if(!el)return;
  const ms=normalizeEpochMs(rawMs);
  if(!ms)return;
  if(synthetic&&el.dataset.tsMs&&el.dataset.tsSynthetic!=='1')return;
  el.dataset.tsMs=String(Math.round(ms));
  if(synthetic)el.dataset.tsSynthetic='1';
  else delete el.dataset.tsSynthetic;
}
function recordTurnMeta(turn){
  if(!turn?.id)return null;
  const prev=state.turnMeta.get(turn.id)||{};
  const startedAtMs=normalizeEpochMs(turn.startedAtMs||turn.startedAt)||prev.startedAtMs||0;
  const completedAtMs=normalizeEpochMs(turn.completedAtMs||turn.completedAt)||prev.completedAtMs||0;
  const durationMs=turnDurationMs(turn)??prev.durationMs;
  const next={startedAtMs,completedAtMs,durationMs};
  state.turnMeta.set(turn.id,next);
  return next;
}
function syncDateDividers(){
  const conv=$('#conversation');
  if(!conv)return;
  for(const old of conv.querySelectorAll(':scope > .chat-date-divider'))old.remove();
  const turns=[...conv.querySelectorAll(':scope > .user-turn')];
  if(!turns.length)return;
  const todayKey=localDateKey(Date.now());
  const keys=new Set();
  for(const el of turns){
    const ms=normalizeEpochMs(el.dataset.tsMs);
    if(ms)keys.add(localDateKey(ms));
  }
  const hasMultipleDays=keys.size>1;
  const showSinglePastDay=keys.size===1&&!keys.has(todayKey);
  if(!hasMultipleDays&&!showSinglePastDay)return;
  let lastKey='';
  for(const el of turns){
    const ms=normalizeEpochMs(el.dataset.tsMs);
    if(!ms)continue;
    const key=localDateKey(ms);
    if(key===lastKey)continue;
    lastKey=key;
    const divider=document.createElement('div');
    divider.className='chat-date-divider';
    divider.dataset.dateKey=key;
    const label=document.createElement('span');
    label.setAttribute('data-i18n-ignore','');
    label.textContent=formatDayHeading(ms);
    divider.append(label);
    conv.insertBefore(divider,el);
  }
}
function syncConversationViewChrome(){
  const tabs=$('#conversationViewTabs'),conv=$('#conversation'),trace=$('#traceView'),countEl=$('#traceStepCount');
  if(!tabs||!conv||!trace)return;
  const userTurns=conv.querySelectorAll(':scope > .user-turn').length;
  const totalSteps=countConversationSteps();
  const hasContent=Boolean(state.active?.id&&(userTurns>0||totalSteps>0||state.turns.size>0));
  tabs.hidden=!hasContent;
  if(!hasContent&&conversationView!=='chat')conversationView='chat';
  if(countEl)countEl.textContent=totalSteps>0?String(totalSteps):'';
  const isTrace=conversationView==='trace'&&hasContent;
  conv.hidden=isTrace;
  trace.hidden=!isTrace;
  for(const btn of tabs.querySelectorAll('[data-conv-view]')){
    const active=btn.dataset.convView===(isTrace?'trace':'chat');
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-selected',String(active));
  }
  const minimap=$('#turnMinimap'),scrollBtn=$('#scrollBottomBtn');
  if(isTrace){
    if(minimap)minimap.hidden=true;
    if(scrollBtn)scrollBtn.hidden=true;
  }else{
    renderTurnMinimap();
  }
}
function setConversationView(view){
  conversationView=view==='trace'?'trace':'chat';
  syncConversationViewChrome();
  if(conversationView==='trace')renderTraceView();
  else syncScrollBottomButton();
}
function traceCategory(item={}){
  if(item.type==='commandExecution')return'commands';
  if(item.type==='fileChange')return'files';
  if(item.type==='reasoning'||item.type==='plan')return'thinking';
  return'tools';
}
function renderTraceView(){
  const root=$('#traceView');
  if(!root)return;
  const scrollTop=root.scrollTop;
  const filters=[
    ['all','All'],
    ['commands','Commands'],
    ['files','Files'],
    ['tools','Tools'],
    ['thinking','Thinking'],
  ];
  const bar=document.createElement('div');
  bar.className='trace-filters';
  for(const [id,label] of filters){
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='trace-filter-btn'+(traceFilter===id?' active':'');
    btn.setAttribute('aria-pressed',String(traceFilter===id));
    btn.textContent=id==='thinking'?(i18n.locale==='zh-CN'?t('Reasoning filter'):'Thinking'):t(label);
    btn.onclick=()=>{traceFilter=id;renderTraceView()};
    bar.append(btn);
  }
  const frag=document.createDocumentFragment();
  frag.append(bar);
  const turns=Array.isArray(state.active?.turns)&&state.active.turns.length
    ?state.active.turns
    :[...state.turns.keys()].map(id=>({id,items:[]}));
  let renderedSteps=0;
  let totalAnySteps=0;
  turns.forEach((turn,turnIndex)=>{
    const turnId=turn?.id;
    if(!turnId)return;
    const itemMap=state.activityItems.get(turnId);
    const ordered=[];
    const seen=new Set();
    if(Array.isArray(turn.items)){
      for(const it of turn.items){
        if(!it||it.type==='userMessage'||it.type==='agentMessage'||it.type==='imageGeneration')continue;
        const id=activityItemId(it);
        if(seen.has(id))continue;
        seen.add(id);
        ordered.push({id,item:itemMap?.get(id)||it});
      }
    }
    if(itemMap){
      for(const [id,it] of itemMap){
        if(seen.has(id))continue;
        ordered.push({id,item:it});
      }
    }
    totalAnySteps+=ordered.length;
    const filtered=traceFilter==='all'?ordered:ordered.filter(x=>traceCategory(x.item)===traceFilter);
    if(!filtered.length)return;
    const section=document.createElement('section');
    section.className='trace-turn';
    const head=document.createElement('header');
    head.className='trace-turn-head';
    const userMsg=(turn.items||[]).find(i=>i?.type==='userMessage');
    const promptPreview=userMsg?textFromInput(userMsg.content).replace(/\s+/g,' ').trim().slice(0,90):'';
    const title=document.createElement('strong');
    title.textContent=promptPreview?`#${turnIndex+1} · ${promptPreview}`:`#${turnIndex+1}`;
    const meta=document.createElement('span');
    meta.className='trace-turn-meta';
    const metaParts=[];
    const tMeta=state.turnMeta.get(turnId);
    const tUsage=state.turnUsage.get(turnId);
    if(tUsage?.totalTokens>0)metaParts.push(`${formatCompactTokens(tUsage.totalTokens)} tok`);
    const dur=formatWorkedDuration(tMeta?.durationMs??turnDurationMs(turn));
    if(dur)metaParts.push(dur);
    const stamp=formatMessageTimestamp(tMeta?.startedAtMs||turn.startedAtMs||turn.startedAt);
    if(stamp)metaParts.push(stamp);
    meta.textContent=metaParts.join(' · ');
    head.append(title,meta);
    section.append(head);
    const list=document.createElement('div');
    list.className='trace-step-list';
    for(const {id,item} of filtered){
      renderedSteps++;
      const cat=traceCategory(item);
      const summary=summarizeActivity(item);
      const stepKey=`${turnId}:${id}`;
      const status=item.status==='inProgress'||summary.active?'running':(item.status==='failed'||(Number.isInteger(item.exitCode)&&item.exitCode!==0)?'errored':item.status||'completed');
      const output=activityOutput(item);
      const row=document.createElement('div');
      row.className=`trace-step is-${cat} is-${status}`;
      const top=document.createElement('div');
      top.className='trace-step-head';
      const iconName=cat==='commands'?'terminal':cat==='files'?'fileDiff':cat==='thinking'?'info':'wrench';
      const icon=document.createElement('span');
      icon.className='trace-step-icon';
      icon.innerHTML=fastIcon(iconName);
      const label=document.createElement('span');
      label.className='trace-step-label';
      const rawDetail=item.type==='commandExecution'?(item.command||summary.detail||''):(summary.detail||'');
      label.textContent=item.type==='commandExecution'?(shortPath(rawDetail)||summary.label):(rawDetail?`${summary.label} ${shortPath(rawDetail)}`:summary.label);
      label.title=rawDetail||summary.label;
      const right=document.createElement('span');
      right.className='trace-step-right';
      const rParts=[];
      if(Number.isInteger(item.exitCode)&&item.exitCode!==0)rParts.push(`${t('Exit code')} ${item.exitCode}`);
      const stepDur=formatWorkedDuration(item.durationMs);
      if(stepDur)rParts.push(stepDur);
      const stepTime=formatMessageTimestamp(item.completedAtMs||item.startedAtMs);
      if(stepTime)rParts.push(stepTime);
      const statusBadge=document.createElement('span');
      statusBadge.className=`trace-step-status ${status}`;
      statusBadge.textContent=t(status);
      right.textContent=rParts.join(' · ');
      top.append(icon,label,right,statusBadge);
      row.append(top);
      if(output){
        const details=document.createElement('details');
        details.className='trace-step-details';
        if(traceViewOpenSteps.has(stepKey))details.open=true;
        details.ontoggle=()=>{if(details.open)traceViewOpenSteps.add(stepKey);else traceViewOpenSteps.delete(stepKey)};
        const sum=document.createElement('summary');
        sum.textContent=t('Show output');
        const pre=document.createElement('pre');
        pre.textContent=output.length>8000?output.slice(0,8000)+'\n…':output;
        details.append(sum,pre);
        row.append(details);
      }
      list.append(row);
    }
    section.append(list);
    frag.append(section);
  });
  if(!renderedSteps){
    const empty=document.createElement('div');
    empty.className='trace-empty';
    empty.textContent=t(totalAnySteps?'No matching steps':'No trace steps yet');
    frag.append(empty);
  }
  root.replaceChildren(frag);
  root.scrollTop=scrollTop;
}
function renderComposerTelemetry(){
  const bar=$('#composerTelemetry');
  if(!bar)return;
  const userTurns=[...document.querySelectorAll('#conversation > .user-turn')];
  const totalSteps=countConversationSteps();
  const rawUsage=state.active?.id?state.tokenUsage.get(state.active.id):null;
  const usage=contextUsageValue(rawUsage);
  const totalTokens=Number(rawUsage?.total?.totalTokens)||0;
  const totalInput=Number(rawUsage?.total?.inputTokens)||0;
  const totalCached=Number(rawUsage?.total?.cachedInputTokens)||0;
  const cacheHitPct=totalInput>0&&totalCached>=0?Math.max(0,Math.min(100,totalCached<totalInput?Math.floor(totalCached/totalInput*100):100)):null;
  if(!userTurns.length&&!usage&&!totalTokens){bar.hidden=true;bar.replaceChildren();syncConversationViewChrome();return}
  const parts=[];
  if(userTurns.length){
    const turnLabel=i18n.locale==='zh-CN'?`${userTurns.length} 轮`:`${userTurns.length} turn${userTurns.length===1?'':'s'}`;
    parts.push(totalSteps>0?`${turnLabel} ${i18n.locale==='zh-CN'?`${totalSteps} 步`:`${totalSteps} step${totalSteps===1?'':'s'}`}`:turnLabel);
  }
  if(totalTokens>0)parts.push(`${formatCompactTokens(totalTokens)} tok`);
  else if(usage?.usedTokens>0)parts.push(`${formatCompactTokens(usage.usedTokens)} tok`);
  if(cacheHitPct!==null)parts.push(`${t('Cache hit')} ${cacheHitPct}%`);
  if(usage){
    const pct=Math.max(0,Math.min(100,Math.round(usage.percent)));
    parts.push(`${pct}%`);
  }
  bar.textContent=parts.join(' · ');
  bar.hidden=!parts.length;
  syncConversationViewChrome();
}
async function loadThreadUsage(threadId){
  if(!threadId||state.active?.id!==threadId)return;
  try{
    const res=await rpc('host/thread/usage',{threadId});
    if(state.active?.id!==threadId||!res)return;
    if(res.tokenUsage){
      const existing=state.tokenUsage.get(threadId);
      const existingTotal=Number(existing?.total?.totalTokens)||0;
      const incomingTotal=Number(res.tokenUsage?.total?.totalTokens)||0;
      const keepExisting=existingTotal>incomingTotal;
      const merged={
        ...existing,
        ...res.tokenUsage,
        ...(keepExisting&&existing?.total?{total:existing.total}:{}),
        ...((keepExisting||!res.tokenUsage.last)&&existing?.last?{last:existing.last}:{}),
        modelContextWindow:keepExisting
          ?(Number(existing?.modelContextWindow)||Number(res.tokenUsage?.modelContextWindow)||0)
          :(Number(res.tokenUsage?.modelContextWindow)||Number(existing?.modelContextWindow)||0),
      };
      capBoundedMap(state.tokenUsage,threadId,merged,200);
    }
    if(res.turnUsage&&typeof res.turnUsage==='object'){
      for(const [tid,u] of Object.entries(res.turnUsage)){
        if(u&&Number(u.totalTokens)>0)capBoundedMap(state.turnUsage,tid,u,400);
      }
    }
    renderContextUsage();
    refreshMessageMetaAll();
    scheduleTraceRender();
  }catch{}
}
function capBoundedMap(map,key,value,max=200){
  if(map.has(key))map.delete(key);
  map.set(key,value);
  while(map.size>max)map.delete(map.keys().next().value);
}
function renderTurnMinimap(){
  const rail=$('#turnMinimap'),conv=$('#conversation');
  if(!rail||!conv)return;
  const turns=[...conv.querySelectorAll(':scope > .user-turn')];
  if(turns.length<2){rail.hidden=true;rail.replaceChildren();return}
  const frag=document.createDocumentFragment();
  turns.forEach((turn,idx)=>{
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='turn-minimap-tick';
    const preview=(turn.querySelector('.user-message')?.textContent||'').replace(/\s+/g,' ').trim().slice(0,80);
    btn.title=preview?`${idx+1}. ${preview}`:`${idx+1}`;
    btn.setAttribute('aria-label',btn.title);
    btn.onclick=()=>{
      readingHistory=true;
      turn.scrollIntoView({behavior:reducedMotion.matches?'auto':'smooth',block:'start'});
    };
    frag.append(btn);
  });
  rail.replaceChildren(frag);
  rail.hidden=false;
  syncActiveMinimapTick();
}
function syncActiveMinimapTick(){
  const rail=$('#turnMinimap'),conv=$('#conversation');
  if(!rail||rail.hidden||!conv)return;
  const ticks=[...rail.querySelectorAll('.turn-minimap-tick')];
  const turns=[...conv.querySelectorAll(':scope > .user-turn')];
  if(!ticks.length||ticks.length!==turns.length)return;
  const convTop=conv.getBoundingClientRect().top+60;
  let activeIdx=0;
  for(let i=0;i<turns.length;i++){
    if(turns[i].getBoundingClientRect().top<=convTop)activeIdx=i;
    else break;
  }
  ticks.forEach((tick,i)=>tick.classList.toggle('active',i===activeIdx));
}
function copyConversationAsMarkdown(){
  const blocks=[];
  const nodes=[...document.querySelectorAll('#conversation > .user-turn, #conversation [data-local-conversation-final-assistant], #conversation .context-compaction-notice, #conversation .turn-outcome-notice')];
  for(const node of nodes){
    if(node.classList.contains('user-turn')){
      const text=(node.dataset.rawText??node.querySelector('.user-message')?.textContent??'').trim();
      const images=[...node.querySelectorAll('.user-message-images [data-image-path]')].map(el=>{
        const alt=String(el.dataset.imageTitle||'Image').replace(/[\[\]]/g,'');
        const p=String(el.dataset.imagePath||'').replace(/[\r\n]/g,'');
        const target=/[\s()<>]/.test(p)?`<${p.replace(/[<>]/g,ch=>encodeURIComponent(ch))}>`:p;
        return `![${alt}](${target})`;
      });
      const stamp=formatMessageTimestamp(node.dataset.tsMs);
      const bodyParts=[text,...images].filter(Boolean);
      if(bodyParts.length)blocks.push(`## ${i18n.locale==='zh-CN'?'用户':'User'}${stamp?` · ${stamp}`:''}\n\n${bodyParts.join('\n\n')}`);
    }else if(node.classList.contains('context-compaction-notice')){
      blocks.push(`> ↻ ${t('Context automatically compacted')}`);
    }else if(node.classList.contains('turn-outcome-notice')){
      if(node.dataset.outcomeKind==='error'){
        const err=(node.dataset.errorRaw||node.querySelector('.turn-outcome-copy')?.textContent||'').trim();
        const quoted=err.replace(/\r?\n/g,'\n> ');
        blocks.push(`> ⚠ ${t('Turn failed')}: ${quoted}`);
      }else{
        blocks.push(`> ■ ${t('Interrupted')}`);
      }
    }else{
      const body=node.querySelector('.message-text');
      const raw=(body?.dataset.raw||body?.textContent||'').trim();
      const stamp=formatMessageTimestamp(node.dataset.tsMs);
      if(raw)blocks.push(`## Codex${stamp?` · ${stamp}`:''}\n\n${raw}`);
    }
  }
  if(!blocks.length){toast(t('No messages to copy'));return}
  const title=$('#threadTitle')?.textContent?.trim();
  const doc=(title?`# ${title}\n\n`:'')+blocks.join('\n\n---\n\n');
  copyTextWithFallback(doc).then(ok=>toast(t(ok?'Copied chat as Markdown':'Copy failed')));
}
function renderContextUsage(){const indicator=$('#contextUsage'),usage=state.active?.id?contextUsageValue(state.tokenUsage.get(state.active.id)):null;renderComposerTelemetry();if(!indicator)return;if(!usage){indicator.hidden=true;indicator.removeAttribute('data-tooltip');return}const percent=Math.max(0,Math.min(usage.percent,100)),rounded=Math.round(percent),remaining=Math.max(0,100-rounded),usedThousands=Math.round(usage.usedTokens/1000),windowThousands=Math.round(usage.contextWindow/1000),status=rounded>=50?`${rounded}% full`:`${rounded}% used (${remaining}% left)`;indicator.hidden=false;indicator.style.setProperty('--context-percent',String(percent));indicator.setAttribute('aria-label',`Context usage: ${rounded}%`);indicator.dataset.tooltip=`Context window:\n${status}\n${usedThousands}k / ${windowThousands}k tokens used`}
function menuTitle(text,back=false,extra=''){return `<div class="model-menu-title-row">${back?`<button type="button" class="model-menu-back" id="modelMenuBack" aria-label="Back">${codexIcon('chevronLeft')}</button>`:''}<div class="model-menu-title">${escapeHtml(text)}</div>${extra}</div>`}
function renderModelMenuMain(){
  modelMenuView='main';
  const menu=$('#modelMenu'),model=selectedModel(),effort=$('#effortSelect');
  const note=state.modelLoadError&&!state.models.length
    ? `<div class="model-menu-note"><span>${escapeHtml(t('Could not load models'))}</span><button type="button" class="model-menu-inline-btn" id="modelRetryBtn">${escapeHtml(t('Retry'))}</button></div>`
    : !state.modelHasEffortOptions
      ? `<div class="model-menu-note">${escapeHtml(t('Fixed reasoning effort'))}</div>`
      : '';
  menu.innerHTML=`<div class="model-menu-view model-menu-view-main">${menuTitle('Reasoning')}<div class="model-menu-list" data-model-menu-efforts></div>${note}<div class="model-menu-separator"></div><button type="button" class="model-submenu-button" id="modelSubmenuButton"><span>Model</span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${codexIcon('chevronRight')}</button></div>`;
  const list=menu.querySelector('[data-model-menu-efforts]');
  if(state.modelHasEffortOptions){
    for(const option of effort.options){
      const button=document.createElement('button');
      button.type='button';
      button.className='model-effort-row';
      button.dataset.value=option.value;
      button.setAttribute('aria-checked',String(option.selected));
      button.innerHTML=`<span>${escapeHtml(reasoningLabel(option.value))}</span><span class="model-check">${option.selected?codexIcon('check'):''}</span>`;
      button.onclick=()=>chooseEffort(option.value);
      list.append(button);
    }
  }
  const retry=menu.querySelector('#modelRetryBtn');
  if(retry)retry.onclick=()=>void reloadModels(true).catch(error=>{if(!error?.silentTransportSwitch)toast(error.message)});
  menu.querySelector('#modelSubmenuButton').onclick=()=>{modelMenuQuery='';renderModelSubmenu(true)};
  syncComposerMenuOffset();
}
function renderModelOptionButton(model,{missing=false}={}){
  const button=document.createElement('button');
  button.type='button';
  button.className='model-option'+(model.model===state.selectedModel?' selected':'');
  button.role='menuitemradio';
  button.dataset.model=model.model;
  button.setAttribute('aria-checked',String(model.model===state.selectedModel));
  const detail=missing?t('Not in current catalog'):(model.description||model.model);
  button.innerHTML=`<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${detail?`<small>${escapeHtml(detail)}</small>`:''}</span><span class="model-check">${model.model===state.selectedModel?codexIcon('check'):''}</span>`;
  button.title=[modelDisplay(model),model.model,model.description].filter(Boolean).join('\n');
  button.onclick=()=>chooseModel(model.model);
  return button;
}
function renderModelSubmenuList(list){
  list.replaceChildren();
  const query=modelMenuQuery.trim();
  const filtered=filterModelsByQuery(state.models,query);
  if(state.modelMissingFromCatalog&&state.selectedModel&&!query){
    const label=document.createElement('div');
    label.className='model-group-label';
    label.textContent=t('Current chat');
    list.append(label,renderModelOptionButton({model:state.selectedModel,displayName:state.selectedModel},{missing:true}));
  }
  if(!filtered.length){
    const empty=document.createElement('div');
    empty.className='model-menu-empty';
    empty.textContent=t(state.modelLoadError&&!state.models.length?'Could not load models':'No matching models');
    list.append(empty);
    return;
  }
  if(query){
    for(const model of filtered)list.append(renderModelOptionButton(model));
    return;
  }
  const grouped=new Map();
  for(const model of filtered){
    const provider=modelProviderOf(model.model)||'other';
    if(!grouped.has(provider))grouped.set(provider,[]);
    grouped.get(provider).push(model);
  }
  const showHeaders=grouped.size>1;
  for(const [provider,models] of grouped){
    if(showHeaders){
      const label=document.createElement('div');
      label.className='model-group-label';
      label.textContent=`${provider} · ${models.length}`;
      list.append(label);
    }
    for(const model of models)list.append(renderModelOptionButton(model));
  }
}
function renderModelSubmenu(focusSearch=false){
  modelMenuView='models';
  const menu=$('#modelMenu');
  const refreshBtn=`<button type="button" class="model-menu-refresh" id="modelMenuRefresh" title="${escapeHtml(t('Refresh models'))}" aria-label="${escapeHtml(t('Refresh models'))}">${codexIcon('refreshCw')}</button>`;
  menu.innerHTML=`<div class="model-menu-view model-menu-view-models">${menuTitle('Model',true,refreshBtn)}<label class="model-menu-search"><span class="icon-slot">${codexIcon('search')}</span><input id="modelSearch" type="search" placeholder="${escapeHtml(t('Search models…'))}" aria-label="${escapeHtml(t('Search models…'))}" autocomplete="off"></label><div class="model-menu-list model-list"></div></div>`;
  menu.querySelector('#modelMenuBack').onclick=()=>{modelMenuQuery='';renderModelMenuMain()};
  menu.querySelector('#modelMenuRefresh').onclick=async event=>{
    const btn=event.currentTarget;
    btn.disabled=true;
    try{await reloadModels(true);toast(t('Refresh models'))}
    catch(error){if(!error?.silentTransportSwitch)toast(error.message)}
    finally{if(btn.isConnected)btn.disabled=false}
  };
  const search=menu.querySelector('#modelSearch');
  const list=menu.querySelector('.model-list');
  search.value=modelMenuQuery;
  search.oninput=event=>{modelMenuQuery=event.currentTarget.value;renderModelSubmenuList(list)};
  search.onkeydown=event=>{
    event.stopPropagation();
    if(event.key==='Escape'){
      event.preventDefault();
      if(search.value){modelMenuQuery='';search.value='';renderModelSubmenuList(list);return}
      closeModelMenu();
      $('#modelButton').focus();
    }else if(event.key==='Enter'){
      event.preventDefault();
      list.querySelector('.model-option')?.click();
    }
  };
  renderModelSubmenuList(list);
  syncComposerMenuOffset();
  requestAnimationFrame(()=>{
    const active=list.querySelector('.model-option.selected');
    active?.scrollIntoView({block:'nearest'});
    if(focusSearch&&!document.documentElement.classList.contains('mobile-device'))search.focus();
  });
}
function chooseEffort(value){
  const effort=$('#effortSelect');
  if(!state.modelHasEffortOptions||![...effort.options].some(option=>option.value===value))return;
  effort.value=value;
  state.selectedEffort=value;
  $('#effortLabel').textContent=reasoningLabel(value);
  if(state.selectedModel)lsSet(`codex-webui-effort:${state.selectedModel}`,value);
  if(state.active){
    const listed=state.threads.find(item=>item.id===state.active.id);
    state.active={...state.active,reasoningEffort:value};
    state.modelDirtyForThread=Boolean(!listed||listed.reasoningEffort!==value||listed.model!==state.active.model);
  }
  refreshOpenConfigSettings();
  closeModelMenu();
  toast(`Reasoning: ${reasoningLabel(value)}`);
}
function syncSheetBackdrop(){
  const backdrop=$('#sheetBackdrop');
  if(!backdrop)return;
  const open=!$('#modelMenu').hidden||!$('#permissionMenu').hidden;
  backdrop.hidden=!open;
}
function openModelMenu(view='main'){closePermissionMenu();toggleAccountMenu(false);setSidebarHelpOpen(false);if(view==='models'){modelMenuQuery='';renderModelSubmenu(true)}else renderModelMenuMain();syncComposerMenuOffset();$('#modelMenu').hidden=false;$('#modelButton').setAttribute('aria-expanded','true');syncSheetBackdrop()}
function toggleModelMenu(){const menu=$('#modelMenu');if(menu.hidden)openModelMenu();else closeModelMenu()}
function closeModelMenu(){const menu=$('#modelMenu');menu.hidden=true;modelMenuView='main';modelMenuQuery='';$('#modelButton').setAttribute('aria-expanded','false');syncSheetBackdrop()}
const permissionModes={
  default:{kind:'legacy',label:'Ask for approval',description:'Always ask for permission before editing external files or using the internet',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'workspace-write'},
  'guardian-approvals':{kind:'legacy',label:'Approve for me',description:'Only ask for actions detected as potentially unsafe',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:'workspace-write'},
  'full-access':{kind:'legacy',label:'Full access',description:'Unrestricted access to the internet and any file on your computer',icon:'terminal',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access'},
};
const PERMISSION_PROFILE_PREFIX='profile:';
const RESERVED_PERMISSION_PROFILE_IDS=new Set(['default','guardian-approvals','full-access','custom']);
function permissionProfileCwd(){if(state.projectless)return null;const path=state.active?.cwd||state.workspaceContext?.cwd||lsGet('codex-webui-project')||state.config.defaultCwd||null;return typeof path==='string'&&path.startsWith('~')&&(state.config.home||'')?(state.config.home||'')+path.slice(1):path}
function permissionProfileId(mode=state.permissionMode){return String(mode||'').startsWith(PERMISSION_PROFILE_PREFIX)?String(mode).slice(PERMISSION_PROFILE_PREFIX.length):null}
function autoReviewSupported(){return state.account?.type==='chatgpt'}
function permissionModeDefinition(mode=state.permissionMode){if(permissionModes[mode])return{mode,...permissionModes[mode]};const profileId=permissionProfileId(mode),profile=profileId&&state.permissionProfiles.find(item=>item.id===profileId);return profile?{kind:'profile',mode,profileId,label:profile.id,description:profile.description||'Custom permission profile',icon:'file',allowed:profile.allowed!==false}:null}
function permissionModeAvailable(mode=state.permissionMode){const selected=permissionModeDefinition(mode);if(!selected||selected.allowed===false)return false;if(mode==='guardian-approvals')return autoReviewSupported();if(mode==='full-access')return state.permissionVisibility.fullAccess;return true}
function normalizePermissionMode({force=false}={}){
  if(permissionModeAvailable())return;
  const mode=state.permissionMode;
  const waitingForData=!force&&((mode==='guardian-approvals'&&!accountLoaded)||(String(mode).startsWith(PERMISSION_PROFILE_PREFIX)&&!permissionProfilesLoaded));
  if(waitingForData)return;
  state.permissionMode='default';
  lsSet('codex-webui-permission-mode','default');
}
function selectedPermission(){normalizePermissionMode();return permissionModeDefinition()||{mode:'default',...permissionModes.default}}
function setPermissionProfiles(profiles=[]){const seen=new Set;state.permissionProfiles=(Array.isArray(profiles)?profiles:[]).flatMap(profile=>{if(!profile||typeof profile.id!=='string')return[];const id=profile.id.trim(),key=id.toLocaleLowerCase();if(!id||id.startsWith(':')||RESERVED_PERMISSION_PROFILE_IDS.has(key)||seen.has(key))return[];seen.add(key);return[{id,description:typeof profile.description==='string'?profile.description:'',allowed:profile.allowed!==false}]});permissionProfilesLoaded=true;normalizePermissionMode();syncPermissionControl()}
async function loadPermissionProfiles(){if(!state.connected)return;const requestId=permissionProfileRequestGate.next();try{const result=await rpc('permissionProfile/list',{cwd:permissionProfileCwd(),limit:100});if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles(result.data||[])}catch{if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles([])}}
function permissionThreadPolicy(){const selected=selectedPermission();if(selected.kind==='profile')return{permissions:selected.profileId};return{approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandbox:selected.sandbox}}
function permissionTurnPolicy(cwd){const selected=selectedPermission();if(selected.kind==='profile')return{permissions:selected.profileId,approvalPolicy:null,approvalsReviewer:null};const sandboxPolicy=selected.sandbox==='danger-full-access'?{type:'dangerFullAccess'}:{type:'workspaceWrite',writableRoots:cwd?[cwd]:[],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false};return{permissions:null,approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandboxPolicy}}
function renderPermissionMenu(){const list=$('#permissionOptions');if(!list)return;list.innerHTML='';const modes=['default'];if(autoReviewSupported())modes.push('guardian-approvals');if(state.permissionVisibility.fullAccess)modes.push('full-access');for(const profile of state.permissionProfiles)modes.push(`${PERMISSION_PROFILE_PREFIX}${profile.id}`);for(const mode of modes){const option=permissionModeDefinition(mode);if(!option)continue;const checked=mode===state.permissionMode,button=document.createElement('button');button.type='button';button.className='permission-option';button.dataset.permissionMode=mode;button.role='menuitemradio';button.disabled=option.allowed===false;button.setAttribute('aria-checked',String(checked));const description=option.allowed===false?'Not allowed by managed settings':option.description;button.innerHTML=`<span class="permission-option-icon">${codexIcon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.optionLabel||option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked?codexIcon('check'):''}</span>`;button.onclick=()=>choosePermissionMode(mode);list.append(button)}}
function syncPermissionSettings(){const autoRow=$('#settingsAutoReviewRow'),autoToggle=$('#settingsAutoReviewToggle'),fullToggle=$('#settingsFullAccessToggle');if(autoRow)autoRow.hidden=true;if(autoToggle)autoToggle.checked=autoReviewSupported();if(fullToggle)fullToggle.checked=state.permissionVisibility.fullAccess;syncTaskNotifySettings()}
const TASK_NOTIFY_STORAGE_KEY='codex-webui-task-notify';
function taskNotifyEnabled(){return lsGet(TASK_NOTIFY_STORAGE_KEY)!=='false'}
function syncTaskNotifySettings(){const toggle=$('#settingsTaskNotifyToggle');if(toggle)toggle.checked=taskNotifyEnabled()&&typeof Notification!=='undefined'&&Notification.permission==='granted'}
async function setTaskNotifyEnabled(enabled){const on=Boolean(enabled);lsSet(TASK_NOTIFY_STORAGE_KEY,String(on));if(on&&'Notification'in window&&Notification.permission==='default'){try{await Notification.requestPermission()}catch{}}syncTaskNotifySettings();if(on&&typeof Notification!=='undefined'&&Notification.permission==='denied')toast(t('Browser notifications are blocked'))}
function maybeNotifyTaskCompleted(p){if(!taskNotifyEnabled())return;if(!('Notification'in window)||Notification.permission!=='granted')return;if(document.hasFocus()&&!document.hidden)return;const thread=state.threads.find(x=>x.id===p.threadId),title=thread?.name||t('Task completed');try{const n=new Notification(t('Task completed'),{body:title,tag:`codex-turn-${p.turn?.id||Date.now()}`});n.onclick=()=>{try{window.focus()}catch{}if(p.threadId){const target=state.threads.find(x=>x.id===p.threadId);void openThread(p.threadId,target||null)}n.close()}}catch{}}
function requestTaskNotifyPermission(){if(taskNotifyEnabled()&&'Notification'in window&&Notification.permission==='default')Notification.requestPermission().catch(()=>{})}
function syncPermissionControl(){normalizePermissionMode();const selected=selectedPermission();$('#modeButton .control-label').textContent=t(state.planMode?'Plan mode':selected.label);$('#modeButton').classList.toggle('active',state.planMode||state.permissionMode!=='default');if($('#settingsPermissionValue'))$('#settingsPermissionValue').textContent=t(selected.label);syncPermissionSettings();renderPermissionMenu()}
function setPermissionMode(mode){if(!permissionModeAvailable(mode))return;const selected=permissionModeDefinition(mode);state.permissionMode=mode;lsSet('codex-webui-permission-mode',mode);syncPermissionControl();closePermissionMenu();toast(selected.label)}
function setPermissionVisibility(kind,enabled){state.permissionVisibility[kind]=Boolean(enabled);lsSet(kind==='autoReview'?'codex-webui-permission-auto-review':'codex-webui-permission-full-access',String(Boolean(enabled)));normalizePermissionMode({force:true});syncPermissionControl()}
function openPermissionMenu(){closeModelMenu();toggleAccountMenu(false);setSidebarHelpOpen(false);syncPermissionControl();syncComposerMenuOffset();$('#permissionMenu').hidden=false;$('#modeButton').setAttribute('aria-expanded','true');syncSheetBackdrop()}
function closePermissionMenu(restoreFocus=false){const menu=$('#permissionMenu');const wasOpen=!menu.hidden;menu.hidden=true;$('#modeButton').setAttribute('aria-expanded','false');syncSheetBackdrop();if(restoreFocus&&wasOpen)$('#modeButton').focus()}
function togglePermissionMenu(){if($('#permissionMenu').hidden)openPermissionMenu();else closePermissionMenu()}
function choosePermissionMode(mode){closePermissionMenu();if(mode==='full-access'&&state.permissionMode!=='full-access'){pendingFullAccessAction='select';const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal();return}setPermissionMode(mode)}
let folderListRequest=0;
async function loadFolders(path=folderBrowse.path){const list=$('#folderList'),request=++folderListRequest,finish=beginPending(list);list.innerHTML='<div class="list-state inline-pending">Loading folders…</div>';try{const response=await fetch(withBase(`/api/folders?path=${encodeURIComponent(path)}`)),data=await response.json();if(request!==folderListRequest)return;if(!response.ok)throw new Error(data.error||'Cannot browse folder');folderBrowse={path:data.path,parent:data.parent,selected:data.path};$('#folderPathInput').value=data.path;$('#folderSelection').textContent=data.path;$('#folderConfirm').disabled=false;$('#folderUp').disabled=!data.parent;list.innerHTML='';for(const folder of data.folders){const b=document.createElement('button');b.type='button';b.className='folder-item';b.innerHTML=`${fastIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;b.ondblclick=()=>loadFolders(folder.path);b.onclick=()=>{if(folderBrowse.selected===folder.path&&document.documentElement.classList.contains('mobile-device')){loadFolders(folder.path);return}folderBrowse.selected=folder.path;$('#folderSelection').textContent=folder.path;$('#folderConfirm').disabled=false;list.querySelectorAll('.folder-item').forEach(x=>x.classList.remove('selected'));b.classList.add('selected')};list.append(b)}if(!data.folders.length)list.innerHTML='<div class="list-state">No subfolders</div>'}catch(e){if(request===folderListRequest){folderBrowse.selected=null;$('#folderConfirm').disabled=true;list.innerHTML=`<div class="list-state">${escapeHtml(t(e.message))}</div>`}}finally{finish()}}
function openFolderPicker(){const dialog=$('#folderDialog');folderBrowse.selected=null;dialog.showModal();const candidate=state.projectless?(state.config.defaultCwd||'~'):(state.active?.cwd||$('#projectPath').textContent||state.config.defaultCwd||'~');loadFolders(candidate);$('#projectlessOption').classList.toggle('selected',state.projectless)}
async function syncWorkspaceContext(path){const requestId=workspaceContextRequestGate.next();try{const response=await fetch(withBase(`/api/workspace/context?cwd=${encodeURIComponent(path)}`),{cache:'no-store'}),context=await response.json();if(!response.ok)throw new Error(context.error||'Workspace context unavailable');if(!workspaceContextRequestGate.isCurrent(requestId)||state.projectless)return;state.workspaceContext=context;if(!state.active)showEmpty();if(!$('#summaryPanel').hidden)syncSummaryPanel()}catch{if(workspaceContextRequestGate.isCurrent(requestId)&&!state.projectless){state.workspaceContext={cwd:path,project:pathBasename(path)||path,environment:'Local',branch:'No branch'};if(!state.active)showEmpty();if(!$('#summaryPanel').hidden)syncSummaryPanel()}}}
function syncProjectControl(){const button=$('#composerProjectButton'),label=$('#composerProjectLabel');button.hidden=Boolean(state.active);label.textContent=state.projectless?t('Tasks'):($('#projectName').textContent||t('Project'))}
function refreshComposerPlaceholder(){const followUpType=state.active?(state.active.source==='cloud'?'cloud':'local'):undefined;$('#prompt').placeholder=resolveComposerPlaceholder({followUpType,composerMode:state.composerMode,cloudStartingState:state.cloudStartingState,isBackgroundSubagentsPanelVisible:state.backgroundAgentsVisible,isGoalModeActive:state.goalMode,isPlanModeActive:state.planMode,placeholderText:state.placeholderText,isHome:!state.active})}
function resolveHomePrefix(value=''){const raw=String(value||'');if(!raw.startsWith('~'))return raw;return state.config.home?state.config.home+raw.slice(1):(state.config.defaultCwd||'.')}
function setWorkspace(path,{skipProfiles=false,persist=true}={}){const name=pathBasename(path)||path,resolved=resolveHomePrefix(path),prevCwd=state.workspaceContext?.cwd||'';workspaceContextRequestGate.next();if(state.projectless||normalizePathKey(prevCwd)!==normalizePathKey(resolved))invalidateCapabilityCatalogs();state.projectless=false;state.workspaceContext={cwd:resolved,project:name,environment:'Local',branch:null};$('#projectPath').textContent=shortPath(path);$('#projectName').textContent=name;if(persist)lsSet('codex-webui-project',path);syncProjectControl();if(!state.active)showEmpty();if(!$('#summaryPanel').hidden)syncSummaryPanel();syncWorkspaceContext(resolved);if(!skipProfiles&&state.connected)loadPermissionProfiles();renderSideFiles()}
function setProjectless({persist=true}={}){workspaceContextRequestGate.next();if(!state.projectless)invalidateCapabilityCatalogs();state.projectless=true;state.workspaceContext=null;$('#projectPath').textContent='~';$('#projectName').textContent=t('Tasks');if(persist)lsSet('codex-webui-project','~');syncProjectControl();if(!state.active){$('#threadPath').textContent='';showEmpty()}if(!$('#summaryPanel').hidden)syncSummaryPanel();if(state.connected)loadPermissionProfiles();renderSideFiles()}
function resetReviewState(){state.turnDiffs.clear();state.activeReview=null;expandedEditedFilesTurns.clear();for(const slot of document.querySelectorAll('.turn-edited-files-slot'))slot.replaceChildren();$('#reviewTab').hidden=true;if(!$('#reviewPanelContent').hidden)setSidePanelView('launcher','New tab');renderChanges();syncReviewControls(null)}
function clearConversationRuntime(){
  clearTimeout(promptFocusPinTimer);
  promptFocusPinTimer=0;
  stopHistoryAnchor();
  clearHistoryControls();
  hideThreadLockBanner();
  historyScrollTop=0;
  readingHistory=false;
  conversationHasUnread=false;
  syncScrollBottomButton(false);
  renderComposerTelemetry();
  renderTurnMinimap();
  clearTimeout(traceRenderTimer);traceRenderTimer=0;
  for(const animation of state.motion.values())animation?.destroy?.();state.items.clear();state.turns.clear();state.turnMeta.clear();state.turnUsage.clear();state.activities.clear();state.activityItems.clear();state.sideTasks.clear();state.dividers.clear();state.motion.clear();state.requestCards.clear();traceViewOpenSteps.clear();expandedEditedFilesTurns.clear();renderSideTasks();syncConversationViewChrome()}
function rememberActiveThread(id){if(id)lsSet(ACTIVE_THREAD_STORAGE_KEY,String(id));else lsRemove(ACTIVE_THREAD_STORAGE_KEY)}
function startNewTask(){
  stopDictation();
  const wasReading=Boolean(state.active||$('#conversation').getAttribute('aria-busy')==='true');
  const alreadyNewChat=!state.active;
  threadNavigationRequestGate.next();
  setMobileSidebarOpen(false);
  resetActiveThreadSync();
  if(alreadyNewChat){composerDraftId++;activeUploadController?.abort();clearComposerDraft(null)}
  else beginComposerDraft();
  setActiveTurnId('');rememberActiveThread(null);state.active=null;state.modelDirtyForThread=false;state.composerMentions=[];state.composerAttachments=[];state.turnWindow=null;clearConversationRuntime();state.changes.clear();resetReviewState();closeComposerAutocomplete();$('#threadTitle').textContent=t('New task');$('#threadPath').textContent=state.projectless?'':$('#projectPath').textContent;$('#prompt').value='';if(!alreadyNewChat)restoreComposerDraft(null);setPlanMode(false);syncProjectControl();syncSelectedModelFromContext();renderContextTray();renderContextUsage();resizePrompt();if(!$('#summaryPanel').hidden)syncSummaryPanel();showEmpty();if(wasReading)revealScene($('#conversation'),'back');renderThreads();renderSideFiles();$('#prompt').focus()
}
function useSelectedFolder(){if(!folderBrowse.selected)return;setWorkspace(folderBrowse.selected);$('#folderDialog').close();startNewTask()}
function useProjectless(){setProjectless();$('#folderDialog').close();startNewTask()}
function titleOf(thread){
  const local=thread?.id&&typeof customThreadTitles[thread.id]==='string'?customThreadTitles[thread.id].trim():'';
  return (local||thread.name||thread.preview||t('Untitled task')).replace(/\s+/g,' ').trim().slice(0,110);
}
function shortPath(path=''){
  const home=state.config.home;
  if(!home||!path)return path;
  const normHome=normalizePathKey(home).replace(/\/+$/,'');
  const normPath=normalizePathKey(path);
  if(!normHome)return path;
  if(normPath===normHome)return'~';
  if(normPath.startsWith(`${normHome}/`)){
    const rest=path.replace(/\\/g,'/').slice(normHome.length);
    return'~'+(path.includes('\\')?rest.replace(/\//g,'\\'):rest);
  }
  return path;
}
function withSidebarProject(thread){
  if(!thread.projectId&&(thread.projectless||thread.workspaceKind==='projectless'))return {...thread,sidebarProject:undefined};
  if(thread.sidebarProject)return thread;
  const threadPath=normalizePathKey(thread.cwd);
  const match=state.threads.find(item=>item.sidebarProject&&(thread.projectId
    ? item.sidebarProject.id===thread.projectId
    : threadPath&&!item.projectId&&normalizePathKey(item.cwd)===threadPath));
  return match?{...thread,sidebarProject:match.sidebarProject}:thread;
}
function addStartedThread(thread){
  if(showingArchived){
    showingArchived=false;
    const archBtn=$('#toggleArchivedChats');
    if(archBtn)archBtn.setAttribute('aria-pressed','false');
    threadListState.generation++;
    threadListState.cursor=null;
    threadListState.hasMore=false;
    threadListState.fullyLoaded=false;
    state.threads=[];
    threadListSignature='';
    void loadAllThreads({reset:true}).catch(()=>{});
  }
  const index=state.threads.findIndex(item=>item.id===thread.id);
  const existing=index<0?null:state.threads.splice(index,1)[0];
  const started=withSidebarProject({...existing,...thread});
  state.threads.unshift(started);
  if(started?.id)threadListState.startedDuringLoad.add(started.id);
  threadListSignature='';
  return started;
}
function sidebarProjectKey(thread={}){
  if(thread.sidebarProject)return 'project:'+thread.sidebarProject.id;
  return thread.projectless||thread.workspaceKind==='projectless'||!thread.cwd?'__tasks__':normalizePathKey(thread.cwd)}
function sidebarProjectName(key){if(key==='__tasks__')return'Tasks';if(key===normalizePathKey(state.config.home))return'Home';return pathBasename(key)||key}
function currentSidebarProjectKey(){
  if(state.active)return sidebarProjectKey(state.active);
  if(state.projectless)return '__tasks__';
  const rawCwd=String(state.workspaceContext?.cwd||$('#projectPath').textContent||'').replace(/^~/,state.config.home);
  const cwdKey=normalizePathKey(rawCwd);
  const current=state.threads.find(thread=>normalizePathKey(thread.cwd)===cwdKey&&thread.sidebarProject);
  return current?sidebarProjectKey(current):cwdKey;
}
function saveSidebarProjectExpansion(){lsSet(SIDEBAR_PROJECT_EXPANSION_KEY,JSON.stringify(sidebarProjectExpansion))}
async function deleteThread(thread){
  if(!thread?.id)return;
  const title=titleOf(thread);
  if(!confirm(t('Delete “{title}”? This permanently deletes the thread and its descendants.',{title})))return;
  try{
    await rpc('thread/delete',{threadId:thread.id});
    const wasActive=state.active?.id===thread.id;
    threadNavigationRequestGate.next();
    activeThreadSyncGeneration++;
    threadListState.generation++;
    threadListState.startedDuringLoad.delete(thread.id);
    pendingThreadApprovals.delete(thread.id);
    if(pinnedThreadIds.delete(thread.id))savePinnedThreads();
    clearUnreadThread(thread.id);
    if(Object.hasOwn(customThreadTitles,thread.id)){delete customThreadTitles[thread.id];saveCustomThreadTitles()}
    state.tokenUsage.delete(thread.id);
    sidebarActiveTurns.delete(thread.id);
    state.threads=state.threads.filter(item=>item.id!==thread.id);
    threadListSignature='';
    if(wasActive)startNewTask();else renderThreads();
    await loadAllThreads({reset:true}).catch(()=>{});
    toast(t('Thread deleted'));
  }catch(error){console.error('Could not delete thread',error);toast(t('Could not delete thread'))}
}
function syncThreadWorkingRow(row,status){
  if(!row)return;
  const tid=row.dataset.id||row.dataset.recentId;
  const hasApproval=Boolean(tid&&pendingThreadApprovals.has(tid));
  const waiting=status?.activeFlags?.some(flag=>flag==='waitingOnApproval'||flag==='waitingOnUserInput')||hasApproval;
  const working=status?.type==='active'&&!waiting;
  row.querySelector('.thread-working-spinner').hidden=!working;
  row.classList.toggle('needs-approval',hasApproval);
  if(hasApproval)row.setAttribute('aria-description',t('Approval required'));
  else if(working)row.setAttribute('aria-description',t('Working'));
  else row.removeAttribute('aria-description');
}
function syncThreadWorkingRows(threadId,status){
  if(!threadId)return;
  for(const row of document.querySelectorAll(`.thread-item[data-id="${CSS.escape(threadId)}"],.sidebar-recent-item[data-recent-id="${CSS.escape(threadId)}"]`)){
    syncThreadWorkingRow(row,status);
  }
}
function updateSidebarThreadActivity(method,params){
  const threadId=params.threadId||state.active?.id;
  if(!threadId)return;
  const turnId=params.turn?.id;
  let status=params.status;
  if(method==='turn/started'){
    if(turnId)sidebarActiveTurns.set(threadId,turnId);
    status={type:'active'};
  }else if(method==='turn/completed'){
    const active=sidebarActiveTurns.get(threadId);
    if(turnId&&active&&turnId!==active)return;
    sidebarActiveTurns.delete(threadId);
    status={type:'idle'};
  }else if(status?.type!=='active'){
    sidebarActiveTurns.delete(threadId);
  }
  if(!status)return;
  const index=state.threads.findIndex(item=>item.id===threadId);
  if(index>=0)state.threads[index]={...state.threads[index],status};
  syncThreadWorkingRows(threadId,status);
  threadListSignature='';
}
function buildThreadRow(thread,{variant='project'}={}){
  const isRecent=variant==='recent';
  const row=document.createElement('div');
  const pinned=isThreadPinned(thread);
  const unread=unreadThreadIds.has(thread.id);
  row.className=(isRecent?'sidebar-recent-item':'thread-item')+(state.active?.id===thread.id?' active':'')+(pinned?' pinned':'')+(unread?' is-unread':'');
  if(isRecent)row.dataset.recentId=thread.id;
  else row.dataset.id=thread.id;
  const customSection=thread.section?.name&&!isPinnedSection(thread.section)?thread.section.name:'';
  row.title=[titleOf(thread),customSection,shortPath(thread.cwd)].filter(Boolean).join(' — ');
  row.setAttribute('role','button');
  row.tabIndex=0;
  const name=document.createElement('span');
  name.className='thread-name';
  name.textContent=titleOf(thread);
  const sectionBadge=customSection?(()=>{const b=document.createElement('span');b.className='thread-section-badge';b.setAttribute('data-i18n-ignore','');b.textContent=customSection;return b})():null;
  const meta=document.createElement('span');
  meta.className='thread-meta';
  const time=document.createElement('time');
  const ageTs=thread.recencyAt||thread.updatedAt;
  time.textContent=formatAge(ageTs);
  time.dataset.short=formatAgeShort(ageTs);
  meta.append(time);
  const archivedRow=showingArchived||Boolean(thread.archived);
  const pin=document.createElement('button');
  pin.type='button';
  pin.className='thread-pin'+(pinned?' active':'');
  pin.hidden=archivedRow;
  pin.title=t(pinned?'Unpin chat':'Pin chat');
  pin.setAttribute('aria-label',t(pinned?'Unpin chat “{title}”':'Pin chat “{title}”',{title:titleOf(thread)}));
  pin.setAttribute('aria-pressed',String(pinned));
  pin.innerHTML=fastIcon('pin');
  pin.onkeydown=event=>event.stopPropagation();
  pin.onclick=event=>{event.stopPropagation();if(archivedRow)return;void togglePinnedThread(thread)};
  const more=document.createElement('button');
  more.type='button';
  more.className='thread-more';
  more.title=t('More actions');
  more.setAttribute('aria-label',t('More actions for “{title}”',{title:titleOf(thread)}));
  more.innerHTML=fastIcon('ellipsis');
  more.onkeydown=event=>event.stopPropagation();
  more.onclick=event=>{event.stopPropagation();openThreadActionSheet(thread)};
  const remove=document.createElement('button');
  remove.type='button';
  remove.className='thread-delete';
  remove.title=t('Delete thread');
  remove.setAttribute('aria-label',t('Delete thread “{title}”',{title:titleOf(thread)}));
  remove.innerHTML=fastIcon('trash');
  remove.onkeydown=event=>event.stopPropagation();
  remove.onclick=event=>{event.stopPropagation();deleteThread(thread)};
  const spinner=document.createElement('span');
  spinner.className='turn-working-spinner thread-working-spinner';
  spinner.setAttribute('aria-hidden','true');
  if(sectionBadge)row.append(spinner,name,sectionBadge,meta,pin,more,remove);
  else row.append(spinner,name,meta,pin,more,remove);
  syncThreadWorkingRow(row,thread.status);
  let longPressFired=false,longPressTouchActive=false,lastLongPressAt=0,startX=0,startY=0;
  row.addEventListener('touchstart',event=>{
    if(event.target.closest('button')||event.touches.length!==1)return;
    longPressFired=false;
    longPressTouchActive=true;
    startX=event.touches[0].clientX;startY=event.touches[0].clientY;
    clearActiveLongPress();
    activeLongPressTimer=setTimeout(()=>{activeLongPressTimer=0;longPressFired=true;lastLongPressAt=Date.now();openThreadActionSheet(thread)},500);
  },{passive:true});
  row.addEventListener('touchmove',event=>{
    if(!activeLongPressTimer||event.touches.length!==1)return;
    if(Math.hypot(event.touches[0].clientX-startX,event.touches[0].clientY-startY)>10)clearActiveLongPress();
  },{passive:true});
  const endTouch=()=>{if(longPressFired)lastLongPressAt=Date.now();longPressTouchActive=false;clearActiveLongPress()};
  row.addEventListener('touchend',endTouch,{passive:true});
  row.addEventListener('touchcancel',endTouch,{passive:true});
  row.addEventListener('contextmenu',event=>{
    if(event.target.closest('input,textarea,button'))return;
    if(activeLongPressTimer||longPressTouchActive||Date.now()-lastLongPressAt<800){event.preventDefault();return}
    event.preventDefault();
    openThreadActionSheet(thread);
  });
  const open=()=>{openThread(thread.id)};
  row.onclick=event=>{
    if(longPressFired){longPressFired=false;event.preventDefault();return}
    if(event.target.closest('.thread-delete,.thread-pin,.thread-more'))return;
    open();
  };
  row.onkeydown=event=>{if(event.target.closest('.thread-delete,.thread-pin,.thread-more'))return;if(event.key==='Enter'||event.key===' '){event.preventDefault();open()}};
  return row;
}
function renderThreads(){
  clearActiveLongPress();
  const list=$('#threadList'),q=$('#threadSearch').value.trim().toLowerCase(),groups=new Map;
  const searchHits=q&&threadSearchState.query===q?threadSearchState.matches:null;
  const focused=list.contains(document.activeElement)?document.activeElement:null;
  const focusedRow=focused?.closest('.thread-item,.sidebar-recent-item');
  const rowId=focusedRow?.dataset.id||focusedRow?.dataset.recentId,wasRecentRow=Boolean(focusedRow?.classList.contains('sidebar-recent-item')),wasDelete=focused?.classList.contains('thread-delete'),wasPin=focused?.classList.contains('thread-pin'),wasMoreAction=focused?.classList.contains('thread-more');
  const focusedGroupKey=focused?.closest('.sidebar-project-group')?.dataset.project||null;
  const focusedSectionKey=focused?.closest('[data-section-group]')?.dataset.sectionGroup||null;
  const groupKey=focused?.closest('.sidebar-project-row')?.parentElement?.dataset.project;
  const sectionHeadKey=focused?.closest('.sidebar-section-row')?.parentElement?.dataset.sectionGroup;
  const wasMoreBtn=focused?.dataset?.moreAction||null,moreGroupKey=focused?.closest('.sidebar-project-group')?.dataset.project||null;
  list.innerHTML='';
  const pinnedList=[];
  const recentPool=[];
  const appendThreadWithSnippet=(parent,thread,showSnippet=true,opts={})=>{
    parent.append(buildThreadRow(thread,opts));
    if(!showSnippet)return;
    const hit=searchHits?.get(thread.id);
    if(hit?.snippet&&!titleOf(thread).toLowerCase().includes(q)){
      const snip=document.createElement('div');
      snip.className='thread-search-snippet';
      snip.setAttribute('data-i18n-ignore','');
      snip.textContent=hit.snippet;
      parent.append(snip);
    }
  };
  for(const thread of state.threads){
    const localMatch=!q||titleOf(thread).toLowerCase().includes(q)||thread.cwd?.toLowerCase().includes(q)||thread.sidebarProject?.name?.toLowerCase().includes(q);
    const fullTextMatch=Boolean(q&&searchHits?.has(thread.id));
    if(!localMatch&&!fullTextMatch)continue;
    if(!showingArchived&&isThreadPinned(thread)){
      pinnedList.push(thread);
      continue;
    }
    if(!showingArchived&&!q)recentPool.push(thread);
    const key=sidebarProjectKey(thread),group=groups.get(key)||{key,name:thread.sidebarProject?.name,threads:[],recency:0};group.threads.push(thread);group.recency=Math.max(group.recency,Number(thread.recencyAt||thread.updatedAt)||0);groups.set(key,group)
  }
  const makeCollapsibleSidebarSection=(sectionClass,dataKey,iconName,labelText,count,defaultExpanded)=>{
    const expKey=`__section:${dataKey}`;
    const expanded=Boolean(q)||(Object.hasOwn(sidebarProjectExpansion,expKey)?sidebarProjectExpansion[expKey]:defaultExpanded);
    const sec=document.createElement('section');
    sec.className=sectionClass;
    sec.dataset.sectionGroup=dataKey;
    const head=document.createElement('button');
    head.type='button';
    head.className='sidebar-section-row';
    head.setAttribute('aria-expanded',String(expanded));
    head.innerHTML=`${fastIcon(iconName)}<span class="sidebar-project-name">${escapeHtml(labelText)}</span><span class="sidebar-project-count" aria-label="${escapeHtml(t('{count} chats',{count}))}">${count}</span>${fastIcon('chevronRight','sidebar-project-chevron')}`;
    const body=document.createElement('div');
    body.className='sidebar-project-threads'+(expanded?' expanded':'');
    body.setAttribute('aria-hidden',String(!expanded));
    body.inert=!expanded;
    const inner=document.createElement('div');
    inner.className='sidebar-project-threads-inner';
    body.append(inner);
    head.onclick=()=>{
      const next=head.getAttribute('aria-expanded')!=='true';
      sidebarProjectExpansion[expKey]=next;
      saveSidebarProjectExpansion();
      head.setAttribute('aria-expanded',String(next));
      body.setAttribute('aria-hidden',String(!next));
      body.inert=!next;
      body.classList.toggle('expanded',next);
    };
    sec.append(head,body);
    return {sec,body,inner};
  };
  if(pinnedList.length){
    const {sec,body,inner}=makeCollapsibleSidebarSection('sidebar-pinned-group','pinned','pin',t('Pinned'),pinnedList.length,true);
    body.style.setProperty('--sidebar-thread-count',String(pinnedList.length));
    for(const tItem of pinnedList)appendThreadWithSnippet(inner,tItem,false);
    list.append(sec);
  }
  if(!showingArchived&&!q&&recentPool.length){
    recentPool.sort((a,b)=>(Number(b.recencyAt||b.updatedAt)||0)-(Number(a.recencyAt||a.updatedAt)||0));
    const capped=recentPool.slice(0,RECENT_THREADS_MAX_LIMIT);
    const showAllRecent=recentThreadsExpanded||capped.length<=RECENT_THREADS_DEFAULT_LIMIT;
    const visibleRecent=showAllRecent?capped:capped.slice(0,RECENT_THREADS_DEFAULT_LIMIT);
    const {sec,body,inner}=makeCollapsibleSidebarSection('sidebar-recent-group','recent','clock',t('Recent'),capped.length,true);
    const hasMoreToggle=capped.length>RECENT_THREADS_DEFAULT_LIMIT;
    body.style.setProperty('--sidebar-thread-count',String(visibleRecent.length+(hasMoreToggle?1:0)));
    for(const tItem of visibleRecent)appendThreadWithSnippet(inner,tItem,false,{variant:'recent'});
    if(hasMoreToggle){
      const moreRow=document.createElement('div');
      moreRow.className='sidebar-project-more';
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='sidebar-project-more-btn';
      btn.dataset.moreAction='recent';
      btn.setAttribute('aria-expanded',String(recentThreadsExpanded));
      btn.textContent=recentThreadsExpanded?t('Show less'):t('Show {count} more',{count:capped.length-RECENT_THREADS_DEFAULT_LIMIT});
      btn.onclick=()=>{recentThreadsExpanded=!recentThreadsExpanded;threadListSignature='';renderThreads()};
      moreRow.append(btn);
      inner.append(moreRow);
    }
    list.append(sec);
  }
  const currentKey=currentSidebarProjectKey(),ordered=[...groups.values()].sort((a,b)=>(a.key===currentKey?-1:b.key===currentKey?1:b.recency-a.recency));
  for(const group of ordered){
    const activeIndex=group.threads.findIndex(thread=>thread.id===state.active?.id);
    const containsActive=activeIndex>=0;
    const expanded=Boolean(q)||showingArchived||(Object.hasOwn(sidebarProjectExpansion,group.key)?sidebarProjectExpansion[group.key]:containsActive||group.key===currentKey);
    const section=document.createElement('section');
    section.className='sidebar-project-group';
    section.dataset.project=group.key;
    const heading=document.createElement('button');
    heading.type='button';
    heading.className='sidebar-project-row';
    heading.setAttribute('aria-expanded',String(expanded));
    const displayName=group.name||sidebarProjectName(group.key);
    heading.title=group.name||(group.key==='__tasks__'?t('Tasks'):shortPath(group.threads[0]?.cwd||group.key));
    heading.innerHTML=`${fastIcon(group.key==='__tasks__'?'messageSquare':'folderOpen')}<span class="sidebar-project-name">${escapeHtml(displayName)}</span><span class="sidebar-project-count" aria-label="${escapeHtml(t('{count} chats',{count:group.threads.length}))}">${group.threads.length}</span>${fastIcon('chevronRight','sidebar-project-chevron')}`;
    section.append(heading);
    const threads=document.createElement('div');
    threads.className='sidebar-project-threads'+(expanded?' expanded':'');
    threads.setAttribute('aria-hidden',String(!expanded));
    threads.inert=!expanded;
    const inner=document.createElement('div');
    inner.className='sidebar-project-threads-inner';
    const baseLimit=sidebarProjectLimits.get(group.key)||DEFAULT_PROJECT_THREAD_LIMIT;
    const showAll=Boolean(q)||group.threads.length<=PROJECT_THREAD_NO_COLLAPSE_LIMIT||baseLimit>=group.threads.length;
    const visibleLimit=showAll?group.threads.length:Math.max(baseLimit,activeIndex>=0?activeIndex+1:0);
    const visibleThreads=group.threads.slice(0,visibleLimit);
    threads.style.setProperty('--sidebar-thread-count',String(visibleThreads.length+(visibleLimit<group.threads.length?1:0)));
    heading.onclick=()=>{const next=heading.getAttribute('aria-expanded')!=='true';sidebarProjectExpansion[group.key]=next;saveSidebarProjectExpansion();heading.setAttribute('aria-expanded',String(next));threads.setAttribute('aria-hidden',String(!next));threads.inert=!next;threads.classList.toggle('expanded',next)};
    for(const thread of visibleThreads){
      appendThreadWithSnippet(inner,thread);
    }
    const remaining=group.threads.length-visibleThreads.length;
    if(remaining>0){
      const moreRow=document.createElement('div');
      moreRow.className='sidebar-project-more';
      const moreBtn=document.createElement('button');
      moreBtn.type='button';
      moreBtn.className='sidebar-project-more-btn';
      moreBtn.dataset.moreAction='step';
      moreBtn.textContent=t('Show {count} more',{count:remaining});
      moreBtn.onclick=()=>{sidebarProjectLimits.set(group.key,visibleLimit+PROJECT_THREAD_PAGE_STEP);threadListSignature='';renderThreads()};
      moreRow.append(moreBtn);
      if(remaining>PROJECT_THREAD_PAGE_STEP){
        const allBtn=document.createElement('button');
        allBtn.type='button';
        allBtn.className='sidebar-project-all-btn';
        allBtn.dataset.moreAction='all';
        allBtn.textContent=t('Show all');
        allBtn.onclick=()=>{sidebarProjectLimits.set(group.key,group.threads.length);threadListSignature='';renderThreads()};
        moreRow.append(allBtn);
      }
      inner.append(moreRow);
    }
    threads.append(inner);
    section.append(threads);
    list.append(section);
  }
  if(!list.children.length){
    if(q&&threadSearchState.loading){
      const searching=document.createElement('div');
      searching.className='list-state inline-pending';
      searching.setAttribute('role','status');
      searching.textContent=t('Searching chats…');
      list.append(searching);
    }else if(threadListState.loadingMore){
      const loading=document.createElement('div');
      loading.className='list-state inline-pending';
      loading.setAttribute('role','status');
      loading.textContent=t('Loading more chats…');
      list.append(loading);
    }else{
      const emptyKey=q&&threadSearchState.query===q?(threadSearchState.error?'Could not search chats':'No messages matched'):(showingArchived?'No archived chats':'No matching tasks');
      list.innerHTML=`<div class="list-state">${escapeHtml(t(emptyKey))}</div>`;
    }
  }else if(q&&threadSearchState.loading){
    const status=document.createElement('div');
    status.className='thread-search-status';
    status.setAttribute('role','status');
    status.textContent=t('Searching chats…');
    list.append(status);
  }else if(q&&threadSearchState.error&&threadSearchState.query===q){
    const status=document.createElement('div');
    status.className='thread-search-status';
    status.setAttribute('role','status');
    status.textContent=t('Could not search chats');
    list.append(status);
  }
  if(threadListState.loadingMore&&ordered.length){
    const footer=document.createElement('div');
    footer.className='thread-list-footer inline-pending';
    footer.setAttribute('role','status');
    footer.textContent=t('Loading more chats…');
    list.append(footer);
  }else if(threadListState.hasMore){
    const footer=document.createElement('div');
    footer.className='thread-list-footer';
    const moreBtn=document.createElement('button');
    moreBtn.type='button';
    moreBtn.className='thread-list-more-btn';
    moreBtn.dataset.moreAction='global';
    moreBtn.textContent=t(threadListState.loadError?'Retry loading chats':'Load more chats');
    moreBtn.onclick=()=>void loadMoreThreads();
    footer.append(moreBtn);
    list.append(footer);
  }
  // List refresh and the navigation paint replace rows. Keep keyboard focus on its logical target.
  const btnSuffix=wasDelete?' .thread-delete':wasPin?' .thread-pin':wasMoreAction?' .thread-more':'';
  const rowSelector=rowId?(wasRecentRow?`.sidebar-recent-item[data-recent-id="${CSS.escape(rowId)}"]${btnSuffix}`:`.thread-item[data-id="${CSS.escape(rowId)}"]${btnSuffix}`):'';
  const fallbackRowSelector=rowId?`.thread-item[data-id="${CSS.escape(rowId)}"]${btnSuffix}`:'';
  const restore=rowId?((focusedSectionKey&&list.querySelector(`[data-section-group="${CSS.escape(focusedSectionKey)}"] ${rowSelector}`))||(focusedGroupKey&&list.querySelector(`[data-project="${CSS.escape(focusedGroupKey)}"] ${rowSelector}`))||list.querySelector(rowSelector)||list.querySelector(fallbackRowSelector)||list.querySelector(`.sidebar-recent-item[data-recent-id="${CSS.escape(rowId)}"]`)||list.querySelector(`.thread-item[data-id="${CSS.escape(rowId)}"]`)):
    wasMoreBtn==='global'?list.querySelector('[data-more-action="global"]'):
    wasMoreBtn==='recent'?list.querySelector('[data-section-group="recent"] [data-more-action="recent"]'):
    wasMoreBtn&&moreGroupKey?list.querySelector(`[data-project="${CSS.escape(moreGroupKey)}"] [data-more-action="${CSS.escape(wasMoreBtn)}"]`):
    sectionHeadKey?list.querySelector(`[data-section-group="${CSS.escape(sectionHeadKey)}"] > .sidebar-section-row`):
    groupKey?list.querySelector(`[data-project="${CSS.escape(groupKey)}"] > .sidebar-project-row`):null;
  restore?.focus({preventScroll:true});
}
const inFlightThreadResumes = new Map();
async function resumeThreadOnce(threadId) {
  if (!threadId) return null;
  let promise = inFlightThreadResumes.get(threadId);
  if (!promise) {
    promise = rpc('thread/resume', {threadId, excludeTurns: true}).finally(() => {
      if (inFlightThreadResumes.get(threadId) === promise) inFlightThreadResumes.delete(threadId);
    });
    inFlightThreadResumes.set(threadId, promise);
  }
  return promise;
}
async function subscribeToLoadedThread(thread) {
  if (!thread?.id || !['idle', 'active'].includes(thread.status?.type)
      || inFlightThreadResumes.has(thread.id)) return;
  const threadId = thread.id, generation = activeThreadSyncGeneration;
  try {
    // Subscribe to the existing server-side thread so pending desktop
    // approval requests reach the browser without starting a second writer.
    const resumed = await resumeThreadOnce(threadId);
    if (generation === activeThreadSyncGeneration && state.active?.id === threadId) {
      const {model: localModel, reasoningEffort: localEffort} = state.active;
      const acceptsDirectInput = resumed?.thread && typeof resumed.thread.canAcceptDirectInput === 'boolean'
        ? resumed.thread.canAcceptDirectInput
        : Boolean(resumed?.thread?.id);
      state.active = {...state.active, ...(resumed?.thread || {}), turns: state.active.turns, canAcceptDirectInput: acceptsDirectInput};
      if (state.modelDirtyForThread) {
        state.active.model = localModel;
        state.active.reasoningEffort = localEffort;
      }
      renderHeader();
      syncSelectedModelFromContext();
    }
  } catch (error) {
    console.warn('Could not subscribe to the loaded Codex thread', error.message);
  }
}
function conversationNotice(message, kind) {
  const node=document.createElement('div');
  node.className='list-state conversation-loading conversation-notice';
  node.dataset.notice=kind;
  node.setAttribute('role','status');
  const label=document.createElement('span');
  label.dataset.i18nUi='';
  label.textContent=message;
  if(kind==='pending'){
    const shape=document.createElement('span');
    shape.className='conversation-skeleton';
    shape.setAttribute('aria-hidden','true');
    shape.innerHTML='<i></i><i></i><i></i>';
    node.append(shape);
  }
  node.append(label);
  return node;
}
function finishConversationRead() {
  const root=$('#conversation');
  endPending(root);
  root.querySelector(':scope > [data-notice=pending]')?.remove();
  $('#threadReadHint').hidden=true;
}
function prepareThread(summary, { preservePromptIfChangedFrom = null } = {}) {
  const prevId=state.active?.id;
  const input=$('#prompt');
  const isSwitch=summary?.id!==prevId;
  const typedDuringLoad=isSwitch&&preservePromptIfChangedFrom!==null&&Boolean(input)&&input.value!==preservePromptIfChangedFrom;
  if(!typedDuringLoad)beginComposerDraft();
  setActiveTurnId('');
  state.active=summary;
  state.modelDirtyForThread=false;
  if(!typedDuringLoad)state.composerMentions=[];
  if(isSwitch){
    if(!typedDuringLoad){
      state.composerAttachments=[];
      if(input)input.value='';
      restoreComposerDraft(summary?.id);
      if(!input?.value.trim())restoreComposerAttachments(summary?.id);
    }else{
      scheduleDraftSave();
    }
    conversationView='chat';
    traceFilter='all';
  }
  state.turnWindow=null;
  clearConversationRuntime();
  state.changes.clear();
  resetReviewState();
  closeComposerAutocomplete();
  renderContextTray();
  resizePrompt();
  renderContextUsage();
  $('#conversation').replaceChildren();
}
function paintReadHistory(thread,root){
  // When a live update beats the snapshot, keep its DOM, latest text and approvals.
  // Fill missing history, then put historical turns before newer, live-only turns.
  const alreadyLive=root.querySelector('.turn')?new Set(state.items.keys()):null;
  for(const turn of thread.turns||[])renderTurn(turn,root,alreadyLive);
  if(alreadyLive){
    const order=new Map((thread.turns||[]).map((turn,index)=>[turn.id,index]));
    const rank=node=>order.get(node.dataset.userTurnId||node.dataset.turnId)??Infinity;
    const nodes=[...root.children],sorted=[...nodes].sort((a,b)=>rank(a)-rank(b));
    let cursor=root.firstElementChild;
    for(const node of sorted){if(node===cursor)cursor=cursor.nextElementSibling;else root.insertBefore(node,cursor)}
  }
  if(!root.children.length)root.append(conversationNotice('No conversation history loaded. Send a message to continue.','empty'));
  if(!alreadyLive)syncTurnRuntime(thread.turns?.at(-1));
}

async function historyPage(threadId, cursor = null) {
  const page = await rpc('thread/turns/list', {
    threadId, cursor, limit: DEFAULT_TURN_PAGE_SIZE, sortDirection: 'desc', itemsView: 'full'
  });
  if (!Array.isArray(page.data) || (page.nextCursor && page.nextCursor === cursor)) {
    throw new Error('Invalid conversation page');
  }
  return { turns: page.data.slice().reverse(), nextCursor: page.nextCursor };
}

async function readOpeningPage(threadId) {
  const [metadata, page] = await Promise.all([
    rpc('thread/read', {threadId, includeTurns: false}),
    historyPage(threadId).catch(error => {
      if (error.silentTransportSwitch) throw error;
      return null;
    })
  ]);
  if (!page?.turns.length && metadata.thread.turns?.length) return metadata;
  if (!page) return rpc('thread/read', {threadId, includeTurns: true});
  return {thread: {...metadata.thread, turns: page.turns}, nextCursor: page.nextCursor};
}

function addHistoryControl(threadId, cursor) {
  if (!cursor) return;
  const button = document.createElement('button');
  button.className = 'load-older';
  button.type = 'button';
  const history = {threadId, cursor, button, controls: [button], retryRequired: false};
  state.turnWindow = history;
  $('#conversation').prepend(button);
  for (const target of ['#changeList', '#sideTaskList', '#summarySideTasks']) {
    const notice = document.createElement('div');
    notice.className = 'history-scope';
    notice.innerHTML = '<span>Only loaded messages are included.</span><button type="button"></button>';
    history.controls.push(notice.querySelector('button'));
    $(target).before(notice);
  }
  for (const control of history.controls) control.onclick = () => loadOlderTurns(history);
  setHistoryLoading(history, false);
}

function setHistoryLoading(history, loading) {
  for (const control of history.controls) {
    control.disabled = loading;
    control.textContent = t(loading ? 'Loading earlier messages…' : history.retryRequired ? 'Retry loading earlier messages' : 'Load earlier messages');
  }
}

function clearHistoryControls() {
  document.querySelectorAll('.history-scope').forEach(node => node.remove());
}

let historyAnchor = null;
function stopHistoryAnchor() {
  historyAnchor?.observer.disconnect();
  historyAnchor = null;
}

function preserveHistoryAnchor(root, anchor, images) {
  if (historyAnchor && Math.abs(root.scrollTop - historyAnchor.scrollTop) <= 2) {
    for (const image of images) historyAnchor.observer.observe(image);
    return historyAnchor.restore;
  }
  stopHistoryAnchor();
  if (!anchor) return;
  const offset = () => anchor.getBoundingClientRect().top - root.getBoundingClientRect().top;
  const top = offset();
  const restore = () => {
    root.scrollTop += offset() - top;
    if (historyAnchor) historyAnchor.scrollTop = root.scrollTop;
  };
  if (images.length) {
    const observer = new ResizeObserver(() => {
      if (historyAnchor?.observer === observer && Math.abs(root.scrollTop - historyAnchor.scrollTop) <= 2) restore();
    });
    historyAnchor = {observer, restore, scrollTop: root.scrollTop};
    for (const image of images) observer.observe(image);
  }
  return restore;
}

function prependHistory(turns, history, nextCursor) {
  const {button} = history;
  const root = $('#conversation'), anchor = button.nextElementSibling;
  const staging = document.createElement('div');
  staging.hidden = true;
  root.prepend(staging);
  const review = state.activeReview, newerReviews = state.turnDiffs;
  state.turnDiffs = new Map();
  const changes = new Map(state.changes), newerTasks = state.sideTasks;
  state.sideTasks = new Map();
  try {
    for (const turn of turns) renderTurn(turn, staging);
    const restore = preserveHistoryAnchor(root, anchor, staging.querySelectorAll('img'));
    button.after(...staging.childNodes);
    (state.active.turns ||= []).unshift(...turns);
    history.cursor = nextCursor;
    if (!nextCursor) {
      button.remove();
      clearHistoryControls();
      state.turnWindow = null;
    }
    restore?.();
  } finally {
    staging.remove();
    for (const [path, change] of changes) state.changes.set(path, change);
    for (const [id, newer] of newerTasks) {
      const task = state.sideTasks.get(id);
      if (!task) state.sideTasks.set(id, newer);
      else {
        for (const [key, value] of Object.entries(newer)) {
          if (value !== '' && value != null) task[key] = value;
        }
      }
    }
    if (newerTasks.size) renderSideTasks();
    for (const [id, diff] of newerReviews) state.turnDiffs.set(id, diff);
    if (review) state.activeReview = review;
    renderChanges();
    syncDateDividers();
    renderComposerTelemetry();
    renderTurnMinimap();
    if(conversationView==='trace')renderTraceView();
  }
}

async function loadOlderTurns(history) {
  const {threadId, cursor, button} = history;
  const current = () => state.turnWindow === history && threadId === state.active?.id;
  if (button.disabled || !current()) return;
  setHistoryLoading(history, true);
  try {
    const page = await historyPage(threadId, cursor);
    if (!current()) return;
    const known = new Set((state.active.turns || []).map(turn => turn.id));
    const older = page.turns.filter(turn => !known.has(turn.id) && !state.turns.has(turn.id));
    prependHistory(older, history, page.nextCursor);
    history.retryRequired = false;
  } catch (error) {
    if (!current()) return;
    history.retryRequired = true;
    if (!error.silentTransportSwitch) toast(t('Could not load earlier messages'));
  } finally {
    setHistoryLoading(history, false);
  }
}

let historyScrollTop = 0, readingHistory = false, userScrolledUpOnOpen = false, userScrollIntent = false, conversationHasUnread = false;
function nearConversationBottom(root) {
  return root.scrollHeight - root.scrollTop - root.clientHeight < 80;
}

function syncScrollBottomButton(unread = false) {
  const btn = $('#scrollBottomBtn'), root = $('#conversation');
  if (!btn || !root) return;
  const distanceFromBottom = root.scrollHeight - root.scrollTop - root.clientHeight;
  if (nearConversationBottom(root)) conversationHasUnread = false;
  else if (unread) conversationHasUnread = true;
  const show = Boolean(root.querySelector('.turn') && distanceFromBottom > 200);
  if (!show && document.activeElement === btn) {
    root.setAttribute('tabindex', '-1');
    root.focus({ preventScroll: true });
    root.addEventListener('blur', () => root.removeAttribute('tabindex'), { once: true });
  }
  btn.hidden = !show;
  btn.classList.toggle('has-unread', show && conversationHasUnread);
}

function resumeFollowingBeforeUpdate() {
  if (readingHistory && nearConversationBottom($('#conversation'))) readingHistory = false;
}

const conversationEl = $('#conversation');
for (const evt of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
  conversationEl.addEventListener(evt, () => { userScrollIntent = true; }, { passive: true });
}
conversationEl.addEventListener('scroll', event => {
  const root = event.currentTarget, top = root.scrollTop;
  if (historyAnchor && Math.abs(top - historyAnchor.scrollTop) > 2) stopHistoryAnchor();
  if (nearConversationBottom(root)) { readingHistory = false; userScrollIntent = false; }
  else if (top < historyScrollTop) { readingHistory = true; if (userScrollIntent) userScrolledUpOnOpen = true; }
  syncScrollBottomButton(false);
  syncActiveMinimapTick();
  const history = state.turnWindow;
  if (top < historyScrollTop && top < 240 && history && !history.retryRequired) void loadOlderTurns(history);
  historyScrollTop = top;
}, {passive: true});
$('#scrollBottomBtn')?.addEventListener('click', () => {
  const root = $('#conversation');
  readingHistory = false;
  userScrolledUpOnOpen = false;
  userScrollIntent = false;
  conversationHasUnread = false;
  $('#scrollBottomBtn')?.classList.remove('has-unread');
  root.scrollTo({ top: root.scrollHeight, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
});

async function openThread(id,fallbackSummary=null){
  stopDictation();
  finishConversationRead();
  const navigationRequest=threadNavigationRequestGate.next();
  setMobileSidebarOpen(false);
  const listedSummary=state.threads.find(x=>x.id===id),summary=listedSummary||fallbackSummary;
  const deferred=Boolean(fallbackSummary&&!listedSummary),provisional=Boolean(!deferred&&summary);
  userScrolledUpOnOpen=false;userScrollIntent=false;
  const root=$('#conversation');
  const promptBeforeOpen=$('#prompt')?.value??'';
  if(!deferred){
    resetActiveThreadSync();
    rememberActiveThread(id);
    if(provisional){prepareThread(summary);renderHeader();renderThreads()}
    else {hideThreadLockBanner();beginComposerDraft();setActiveTurnId('')}
  }
  const generation=activeThreadSyncGeneration;
  const isCurrent=()=>generation===activeThreadSyncGeneration&&threadNavigationRequestGate.isCurrent(navigationRequest);
  beginPending(root,()=>{
    // This timer may add a hint, never erase live messages, optimistic input or approvals.
    if(!provisional||root.childElementCount){$('#threadReadHint').hidden=false;return}
    root.append(conversationNotice('Loading conversation…','pending'));
  });
  try{
    const result=await readOpeningPage(id);
    if(!isCurrent())return false;
    const latest=state.threads.find(item=>item.id===id);
    const thread=withSidebarProject({...(latest??summary),...result.thread});
    if(latest&&latest!==listedSummary){
      thread.sidebarProject=latest.sidebarProject;
      thread.projectId=latest.projectId;
    }
    resetActiveThreadSync();
    if(!provisional)prepareThread(thread,{preservePromptIfChangedFrom:promptBeforeOpen});
    const preserveLocalModel=provisional&&state.modelDirtyForThread;
    const localModel=state.active?.model,localEffort=state.active?.reasoningEffort;
    state.active=thread;
    if(preserveLocalModel){
      state.active.model=localModel;
      state.active.reasoningEffort=localEffort;
      state.modelDirtyForThread=true;
    }else{
      state.modelDirtyForThread=false;
    }
    pendingThreadApprovals.delete(thread.id);
    clearUnreadThread(thread.id);
    rememberActiveThread(thread.id);
    renderHeader();
    syncSelectedModelFromContext();
    renderThreads();
    paintReadHistory(thread,root);
    addHistoryControl(id,result.nextCursor);
    revealScene(root);
    scrollOpenedThreadToBottom();
    scheduleActiveThreadSync(0);
    void loadThreadUsage(thread.id);
    void subscribeToLoadedThread(thread);
    return true;
  }catch(e){
    if(!isCurrent())return false;
    if(deferred){toast(e?.message||'Could not load side task');return false}
    if(lsGet(ACTIVE_THREAD_STORAGE_KEY)===String(id))rememberActiveThread(null);
    if(!summary||state.active?.id!==id){if(!state.active)showEmpty();return false}
    if(root.querySelector('.turn'))toast('Could not load history. Send a message to start fresh.');
    else root.replaceChildren(conversationNotice('Could not load history. Send a message to start fresh.','error'));
    return false;
  }finally{
    if(isCurrent())finishConversationRead();
  }
}

function renderHeader(){const thread=state.active;if(!thread)return;$('#threadTitle').textContent=titleOf(thread);if(thread.projectless){state.workspaceContext=null;$('#projectName').textContent=t('Tasks');$('#projectPath').textContent='~';$('#threadPath').textContent='';renderSideFiles()}else{$('#threadPath').textContent=shortPath(thread.cwd);setWorkspace(thread.cwd||state.config.home,{persist:false})}syncProjectControl();syncSelectedModelFromContext();refreshComposerPlaceholder();$('#threadSource').textContent=thread.source||'local'}
function showEmpty(){const root=$('#conversation');if(root.querySelector('[data-notice=pending]')&&root.getAttribute('aria-busy')==='true')return;const project=state.projectless?null:(state.workspaceContext?.project||$('#projectName').textContent?.trim());root.innerHTML=`<div class="empty-state" id="emptyState">${codexInterfaceMark('empty-codex-mark')}<h1>${project?`What can I help with in ${escapeHtml(project)}?`:'What can I help?'}</h1></div>`}
function ensureTurnTimeline(turnId,root=$('#conversation')){let turn=state.turns.get(turnId);if(turn?.isConnected)return turn;turn=document.createElement('article');turn.className='turn assistant-turn native-turn-timeline';turn.dataset.turnId=turnId;turn.innerHTML='<div class="assistant-body"><div class="turn-event-stream"></div></div><div class="worked-for-divider" data-worked-for-divider hidden><span>Worked</span><div></div></div><div class="turn-final-slot"></div><div class="turn-edited-files-slot"></div><div class="turn-outcome-slot"></div>';root.append(turn);state.turns.set(turnId,turn);state.dividers.set(turnId,turn.querySelector('[data-worked-for-divider]'));return turn}
function formatTurnErrorMessage(error){
  let raw='';
  if(typeof error==='string')raw=error.trim();
  else if(error&&typeof error==='object'){
    raw=String(error.message||'').trim();
    if(raw.startsWith('{')){
      try{
        const parsed=JSON.parse(raw);
        const unwrapped=parsed?.error?.message||parsed?.message;
        if(typeof unwrapped==='string'&&unwrapped.trim())raw=unwrapped.trim();
      }catch{}
    }
    const extra=typeof error.additionalDetails==='string'?error.additionalDetails.trim():'';
    if(extra&&!raw.includes(extra))raw=raw?`${raw}\n${extra}`:extra;
  }
  return raw;
}
function syncTurnOutcomeNotice(turn,root=$('#conversation')){
  if(!turn?.id)return;
  const status=turn.status||'';
  const hasError=Boolean(turn.error)||status==='failed';
  const isInterrupted=status==='interrupted';
  const existing=state.turns.get(turn.id);
  if(!hasError&&!isInterrupted){
    if(existing){
      const slot=existing.querySelector(':scope > .turn-outcome-slot');
      if(slot)slot.replaceChildren();
    }
    return;
  }
  const timeline=ensureTurnTimeline(turn.id,root);
  let slot=timeline.querySelector(':scope > .turn-outcome-slot');
  if(!slot){
    slot=document.createElement('div');
    slot.className='turn-outcome-slot';
    timeline.append(slot);
  }
  const notice=document.createElement('div');
  if(hasError){
    const msg=formatTurnErrorMessage(turn.error)||t('Turn failed');
    notice.className='turn-outcome-notice is-error';
    notice.setAttribute('role','alert');
    notice.dataset.outcomeKind='error';
    notice.dataset.errorRaw=msg;
    notice.innerHTML=`<span class="turn-outcome-icon" aria-hidden="true">${fastIcon('info')}</span><div class="turn-outcome-copy" data-i18n-ignore></div><button type="button" class="turn-outcome-retry" data-retry-turn="${escapeHtml(turn.id)}" data-i18n-ui>${fastIcon('rotateCcw')}<span>${escapeHtml(t('Retry'))}</span></button>`;
    notice.querySelector('.turn-outcome-copy').textContent=msg;
    notice.querySelector('.turn-outcome-retry').onclick=()=>void retryTurnPrompt(turn.id);
  }else{
    notice.className='turn-outcome-notice is-interrupted';
    notice.setAttribute('role','status');
    notice.dataset.outcomeKind='interrupted';
    notice.innerHTML=`<span class="turn-outcome-icon" aria-hidden="true">${fastIcon('info')}</span><div class="turn-outcome-copy"></div>`;
    notice.querySelector('.turn-outcome-copy').textContent=t('Interrupted');
  }
  slot.replaceChildren(notice);
  timeline.classList.add('has-content');
}
function promptForTurn(turnId){
  if(!turnId)return null;
  const turn=(state.active?.turns||[]).find(x=>x?.id===turnId);
  const userItem=Array.isArray(turn?.items)?turn.items.find(x=>x?.type==='userMessage'):null;
  if(userItem&&Array.isArray(userItem.content)){
    const text=textFromInput(userItem.content);
    const images=userItem.content
      .filter(p=>p&&(p.type==='localImage'||p.type==='image')&&typeof (p.path||p.url)==='string'&&(p.path||p.url).trim())
      .map(p=>({type:p.type==='localImage'?'localImage':'image',value:(p.path||p.url).trim()}));
    if(text.trim()||images.length)return{text,images};
  }
  let node=document.querySelector(`#conversation .user-turn[data-user-turn-id="${CSS.escape(turnId)}"]`);
  if(!node){
    const prev=state.turns.get(turnId)?.previousElementSibling;
    if(prev?.classList?.contains('user-turn'))node=prev;
  }
  if(!node)return null;
  const text=node.dataset.rawText??node.querySelector('.user-message')?.textContent??'';
  const images=[...node.querySelectorAll('.user-message-images [data-image-path]')].map(el=>({type:'localImage',value:el.dataset.imagePath})).filter(x=>x.value);
  return(text.trim()||images.length)?{text,images}:null;
}
async function retryTurnPrompt(turnId){
  if(!state.connected){toast(t('Connecting to Codex… Please wait.'));return}
  if(submittingPrompt||activeTurnId()){toast(t('Please wait for the current request to finish.'));return}
  if(!state.active){toast(t('Start a conversation first'));return}
  const payload=promptForTurn(turnId);
  if(!payload){toast(t('Could not find prompt to retry'));return}
  const inputItems=[];
  if(payload.text.trim())inputItems.push({type:'text',text:payload.text});
  for(const img of payload.images){
    inputItems.push(img.type==='localImage'?{type:'localImage',path:img.value}:{type:'image',url:img.value});
  }
  const originThreadId=state.active.id,originGeneration=activeThreadSyncGeneration;
  const originChanged=()=>activeThreadSyncGeneration!==originGeneration||state.active?.id!==originThreadId;
  submittingPrompt=true;
  readingHistory=false;
  const chosenModel=state.selectedModel||undefined;
  const chosenEffort=state.modelHasEffortOptions&&state.selectedEffort?state.selectedEffort:undefined;
  let optimisticId=null;
  try{
    let resumed=false;
    if(state.active.canAcceptDirectInput!==true){
      await resumeActiveThread();
      resumed=true;
      if(originChanged())return;
    }
    hideThreadLockBanner();
    const optimistic={id:'local-'+Date.now(),type:'userMessage',content:inputItems};
    optimisticId=optimistic.id;
    upsertItem(optimistic,'optimistic');
    const sendTurn=async()=>{
      const turnParams={threadId:originThreadId,input:inputItems,cwd:state.active.cwd,...permissionTurnPolicy(state.active.cwd)};
      if(chosenModel)turnParams.model=chosenModel;
      if(chosenEffort)turnParams.effort=chosenEffort;
      await rpc('turn/start',turnParams);
    };
    try{await sendTurn()}catch(err){
      if(originChanged())return;
      if(!resumed&&bridgeErrorCode(err)===THREAD_NOT_FOUND){
        await resumeActiveThread();
        if(originChanged())return;
        await sendTurn();
      }else throw err;
    }
    if(originChanged())return;
    if(chosenModel)state.active.model=chosenModel;
    state.active.reasoningEffort=chosenEffort??(selectedModel()?.defaultReasoningEffort||null);
    state.modelDirtyForThread=false;
    toast(t('Retry sent'));
  }catch(error){
    if(originChanged()){if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}return}
    if(bridgeErrorCode(error)===THREAD_ACTIVE_WRITER){
      if(!payload.images.length&&payload.text.trim()){
        const qr=await tryQueueLockedThread({threadId:originThreadId,text:payload.text,optimisticId,originChanged,inputItems,clearDraft:false,hasCustomModelChoice:Boolean(chosenModel&&state.active?.model&&chosenModel!==state.active.model)});
        if(qr.queued)return;
        if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}
        showThreadLockBanner({threadId:originThreadId,text:payload.text,rawText:payload.text,mentions:[],attachments:[],model:chosenModel,effort:chosenEffort});
        if(!qr.errorShown&&!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200);
        return;
      }
      if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}
      showThreadLockBanner({threadId:originThreadId,text:payload.text,rawText:payload.text,mentions:[],attachments:[],model:chosenModel,effort:chosenEffort});
    }else if(optimisticId){
      state.items.get(optimisticId)?.remove();state.items.delete(optimisticId);
    }
    if(!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200);
  }finally{
    submittingPrompt=false;
  }
}
function formatWorkedDuration(durationMs){if(!Number.isFinite(durationMs)||durationMs<1000)return null;const seconds=Math.max(1,Math.round(durationMs/1000));if(seconds<60)return`${seconds}s`;const minutes=Math.floor(seconds/60),rest=seconds%60;return rest?`${minutes}m ${rest}s`:`${minutes}m`}
function turnDurationMs(turn={}){if(Number.isFinite(turn.durationMs))return turn.durationMs;if(Number.isFinite(turn.startedAt)&&Number.isFinite(turn.completedAt))return Math.max(0,(turn.completedAt-turn.startedAt)*1000);if(Number.isFinite(turn.startedAtMs)&&Number.isFinite(turn.completedAtMs))return Math.max(0,turn.completedAtMs-turn.startedAtMs);return undefined}
function syncWorkedForDivider(turnId,durationMs){const turn=state.turns.get(turnId),divider=state.dividers.get(turnId);if(!turn||!divider)return;if(Number.isFinite(durationMs))turn.dataset.durationMs=String(durationMs);const hasActivity=Boolean(turn.querySelector('[data-agent-activity-group]')),hasFinal=Boolean(turn.querySelector('[data-local-conversation-final-assistant]')),hasEdited=Boolean(turn.querySelector('.turn-edited-files-slot > *')),hasOutcome=Boolean(turn.querySelector('.turn-outcome-slot > *'));turn.classList.toggle('has-content',Boolean(turn.querySelector('.turn-event-stream > *, .turn-final-slot > *, .turn-edited-files-slot > *, .turn-outcome-slot > *')));divider.hidden=!(hasActivity&&(hasFinal||hasOutcome||hasEdited));const duration=formatWorkedDuration(Number(turn.dataset.durationMs));divider.querySelector('span').textContent=duration?`Worked for ${duration}`:'Worked'}
function orderChildren(parent,nodes,paired=false){
  let cursor=parent.firstElementChild;
  for(const node of nodes){
    while(cursor&&!nodes.has(cursor))cursor=cursor.nextElementSibling;
    if(cursor===node)cursor=cursor.nextElementSibling;
    else if(cursor)cursor.before(...(paired?[node,node.nextElementSibling]:[node]));
  }
}
function reconcileTurnStream(turnId,stream,events){
  const blocks=new Set(),groups=new Map(),changed=new Set();
  let previous,group;
  for(const el of events){
    if(el.parentElement===stream){
      blocks.add(el);
      previous=null;
      continue;
    }
    const source=el.closest('[data-agent-activity-group]');
    if(!source||source.parentElement!==stream)continue;
    if(source!==previous){
      group=blocks.has(source)?createActivityGroup(stream,el.dataset.itemId):source;
      blocks.add(group);
      groups.set(group,new Set());
      previous=source;
    }
    if(group!==source){
      group.querySelector('.activity-items').append(el,el.nextElementSibling);
      changed.add(source);
      changed.add(group);
    }
    groups.get(group).add(el);
  }
  for(const [activity,rows] of groups)orderChildren(activity.querySelector('.activity-items'),rows,true);
  for(const activity of changed){
    if(!activity.querySelector('.activity-item')){activity.remove();continue}
    updateActivitySummary(activity);
  }
  orderChildren(stream,blocks);
  if(stream.lastElementChild?.matches('[data-agent-activity-group]'))state.activities.set(turnId,stream.lastElementChild);
}
function renderTurn(turn,root=$('#conversation'),preserveItems=null){
  recordTurnMeta(turn);
  const stream=state.turns.get(turn.id)?.querySelector('.turn-event-stream');
  const events=stream?new Set():null;
  let hasFileChange=false;
  for(const [index,item] of (turn.items||[]).entries()){
    if(preserveItems?.has(item.id))continue;
    if(item?.type==='fileChange')hasFileChange=true;
    const steering=index>0||String(item.legacyId??item.id).startsWith('host-user-');
    const el=upsertItem(item,turn.id,root,false,steering);
    if(el)events?.add(el);
  }
  if(hasFileChange){syncTurnReviewFromItems(turn.id);renderChanges()}
  if(stream&&!preserveItems)reconcileTurnStream(turn.id,stream,events);
  syncTurnEditedFilesCard(turn.id);
  syncTurnOutcomeNotice(turn,root);
  syncWorkedForDivider(turn.id,turnDurationMs(turn));
  syncTurnMessageMeta(turn.id);
  if(root===$('#conversation')){syncDateDividers();renderComposerTelemetry()}
}
function textFromInput(content=[]){return content.filter(x=>x.type==='text').map(x=>x.text).join('\n')}
function renderUserMessageNode(target,rawText){
  target.replaceChildren();
  const parts=splitUserMessageLinks(rawText);
  if(!parts.length){target.textContent=rawText;return}
  for(const part of parts){
    if(part.type==='thread'){
      const a=document.createElement('a');
      a.className='codex-thread-link';
      a.href='#codex-thread';
      a.dataset.codexThread=part.threadId;
      a.textContent=part.label;
      target.append(a);
    }else{
      target.append(document.createTextNode(part.value));
    }
  }
}
function userImageKey(item,cwd=''){
  const refs=itemImageReferences(item).map(img=>img.source).join('\0');
  return refs?`${cwd}\0${refs}`:'';
}
let queuedSyncUntil=0,queuedSyncBaselineTurnId='',localQueuedSeq=0;
function claimOptimisticUser(item,root){if(String(item.id).startsWith('local-'))return null;const text=textFromInput(item.content),imgKey=userImageKey(item,imageCwd(item)),candidates=[...root.querySelectorAll('.user-turn[data-optimistic-user="true"]')];const el=candidates.find(node=>{if((node.dataset.claimText??node.dataset.rawText??node.querySelector('.user-message')?.textContent)!==text)return false;if(!text)return(node.dataset.imageKey||'')===imgKey;return true});if(!el)return null;for(const[id,node]of state.items)if(node===el)state.items.delete(id);delete el.dataset.optimisticUser;delete el.dataset.claimText;delete el.dataset.queued;el.querySelector(':scope > .user-queued-badge')?.remove();state.items.set(item.id,el);return el}
function markUserBubbleQueued(el){
  if(!el)return;
  el.dataset.queued='true';
  if(!el.querySelector(':scope > .user-queued-badge')){
    const badge=document.createElement('div');
    badge.className='user-queued-badge';
    badge.setAttribute('role','status');
    badge.textContent=t('Queued via Desktop — waiting for reply…');
    el.append(badge);
  }
}
async function tryQueueLockedThread({threadId,text,optimisticId=null,originChanged,inputItems=null,clearDraft=true,hasCustomModelChoice=false}){
  if(!threadId||!text?.trim())return {queued:false,errorShown:false};
  try{
    await rpc('host/thread/queue',{threadId,message:text});
    if(originChanged())return {queued:true,errorShown:false};
    hideThreadLockBanner();
    const lastTurn=state.active?.turns?.at(-1);
    queuedSyncBaselineTurnId=lastTurn?.id||'';
    queuedSyncUntil=Date.now()+35_000;
    let bubble=optimisticId?state.items.get(optimisticId):null;
    if(!bubble){
      const content=Array.isArray(inputItems)&&inputItems.length?inputItems:[{type:'text',text}];
      const opt={id:`local-q-${Date.now()}-${++localQueuedSeq}`,type:'userMessage',content};
      upsertItem(opt,'optimistic');
      bubble=state.items.get(opt.id);
    }
    markUserBubbleQueued(bubble);
    if(clearDraft)clearComposerDraft(threadId);
    scrollBottom();
    scheduleActiveThreadSync(800);
    toast(t(hasCustomModelChoice?'Queued via Desktop (uses session model)':'Sent via desktop queue — waiting for reply…'),4200);
    return {queued:true,errorShown:false};
  }catch(queueErr){
    const showErr=!originChanged()&&!queueErr?.silentTransportSwitch;
    if(showErr){
      toast(queueErr?.message?`${t('Could not queue message')}: ${queueErr.message}`:t('Could not queue message'),4800);
    }
    return {queued:false,errorShown:showErr};
  }
}
function placeUserMessage(el,turnId,root,steering){
  const timeline=state.turns.get(turnId);
  const inStream=steering??Boolean(root.querySelector(`.user-turn[data-user-turn-id="${CSS.escape(turnId)}"]`)
    ||timeline?.querySelector('.turn-event-stream > *, .turn-final-slot > *'));
  el.dataset.userTurnId=turnId;
  if(inStream){
    ensureTurnTimeline(turnId,root).querySelector('.turn-event-stream').append(el);
  }else if(timeline?.isConnected){
    root.insertBefore(el,timeline);
  }else{
    root.append(el);
  }
}
function agentMessageIdFamily(id){const value=String(id||'');return /^item[-_]/.test(value)?'app':/^(?:msg_|host-message-)/.test(value)?'rollout':''}
function claimEquivalentAgentMessage(item,turnId){const family=agentMessageIdFamily(item.id);if(!family)return null;const text=agentMessageText(item,''),commentary=item.phase==='commentary';for(const[id,node]of state.items){if(agentMessageIdFamily(id)===family||node.closest('[data-turn-id]')?.dataset.turnId!==turnId)continue;const body=node.querySelector('.message-text'),existingCommentary=node.dataset.localConversationCommentary!==undefined;if(existingCommentary===commentary&&body?.dataset.raw===text){state.items.set(item.id,node);return node}}return null}
function placeAgentMessage(el,item,timeline){const commentary=item.phase==='commentary',slot=timeline.querySelector(commentary?'.turn-event-stream':'.turn-final-slot');el.className=commentary?'assistant-response assistant-commentary':'assistant-response';if(commentary){delete el.dataset.localConversationFinalAssistant;el.dataset.localConversationCommentary=''}else{delete el.dataset.localConversationCommentary;el.dataset.localConversationFinalAssistant=''}if(el.parentElement!==slot)slot.append(el)}
function imageCwd(item={}){return item.cwd||state.active?.cwd||state.config.defaultCwd||'.'}
function sideTaskStatus(item,threadId){const agent=item.agentsStates?.[threadId];if(agent?.status)return agent.status;if(item.type==='subAgentActivity')return item.kind==='interrupted'?'interrupted':'running';return item.status==='failed'?'errored':item.status==='completed'?'completed':'running'}
function updateSideTasks(item){if(item.type==='collabAgentToolCall'){for(const threadId of item.receiverThreadIds||[]){const previous=state.sideTasks.get(threadId)||{};state.sideTasks.set(threadId,{...previous,threadId,prompt:item.prompt||previous.prompt||'',model:item.model||previous.model||'',reasoningEffort:item.reasoningEffort||previous.reasoningEffort||'',status:sideTaskStatus(item,threadId),message:item.agentsStates?.[threadId]?.message||previous.message||''})}}else if(item.type==='subAgentActivity'){const previous=state.sideTasks.get(item.agentThreadId)||{};state.sideTasks.set(item.agentThreadId,{...previous,threadId:item.agentThreadId,agentPath:item.agentPath||previous.agentPath||'',status:sideTaskStatus(item,item.agentThreadId)})}renderSideTasks()}
function updateMessageMeta(bar,el,kind,turnId='',{showTurnSummary=true}={}){
  if(!bar||!el)return;
  const resolvedTurnId=turnId||el.dataset.userTurnId||el.closest('[data-turn-id]')?.dataset.turnId||'';
  const tsMs=normalizeEpochMs(el.dataset.tsMs);
  const steps=kind==='assistant'&&showTurnSummary?countTurnSteps(resolvedTurnId):0;
  const turnTok=kind==='assistant'&&showTurnSummary?(Number(state.turnUsage.get(resolvedTurnId)?.totalTokens)||0):0;
  let meta=bar.querySelector(':scope > .msg-meta');
  if(!tsMs&&!steps&&!turnTok){meta?.remove();return}
  if(!meta){
    meta=document.createElement('span');
    meta.className='msg-meta';
    meta.setAttribute('data-i18n-ignore','');
    bar.append(meta);
  }
  meta.replaceChildren();
  if(kind==='assistant'){
    const sep=document.createElement('span');
    sep.className='msg-meta-sep';
    sep.setAttribute('aria-hidden','true');
    meta.append(sep);
  }
  if(turnTok>0){
    const tokEl=document.createElement('span');
    tokEl.className='msg-tokens';
    tokEl.textContent=`${formatCompactTokens(turnTok)} tok`;
    meta.append(tokEl);
  }
  if(steps>0){
    const stepEl=document.createElement('span');
    stepEl.className='msg-steps';
    stepEl.textContent=i18n.locale==='zh-CN'?`${steps} 步`:`${steps} ${steps===1?'step':'steps'}`;
    meta.append(stepEl);
  }
  if(tsMs){
    const timeEl=document.createElement('time');
    timeEl.className='msg-time';
    timeEl.dateTime=new Date(tsMs).toISOString();
    timeEl.title=formatFullTimestamp(tsMs);
    timeEl.textContent=formatMessageTimestamp(tsMs);
    meta.append(timeEl);
  }
}
function syncTurnMessageMeta(turnId){
  if(!turnId)return;
  const tMeta=state.turnMeta.get(turnId);
  const turnEl=state.turns.get(turnId);
  const finals=[...(turnEl?.querySelectorAll('[data-local-conversation-final-assistant]')||[])];
  finals.forEach((finalEl,idx)=>{
    const isLast=idx===finals.length-1;
    if((tMeta?.completedAtMs||tMeta?.startedAtMs)&&(!finalEl.dataset.tsMs||finalEl.dataset.tsSynthetic==='1'))stampMessageTime(finalEl,tMeta.completedAtMs||tMeta.startedAtMs,false);
    const bar=finalEl.querySelector(':scope > .msg-actions');
    const forkBtn=bar?.querySelector('[data-fork-turn]');
    if(forkBtn)forkBtn.hidden=!isLast||!turnId||turnId==='optimistic'||activeTurnId()===turnId;
    updateMessageMeta(bar,finalEl,'assistant',turnId,{showTurnSummary:isLast});
  });
  for(const userEl of document.querySelectorAll(`.user-turn[data-user-turn-id="${CSS.escape(turnId)}"]`)){
    if(tMeta?.startedAtMs&&(!userEl.dataset.tsMs||userEl.dataset.tsSynthetic==='1'))stampMessageTime(userEl,tMeta.startedAtMs,false);
    updateMessageMeta(userEl.querySelector(':scope > .msg-actions'),userEl,'user',turnId);
  }
}
function refreshMessageMetaAll(){
  for(const userEl of document.querySelectorAll('#conversation .user-turn')){
    updateMessageMeta(userEl.querySelector(':scope > .msg-actions'),userEl,'user');
  }
  for(const turnEl of document.querySelectorAll('#conversation [data-turn-id]')){
    syncTurnMessageMeta(turnEl.dataset.turnId);
  }
  syncDateDividers();
}
function ensureMessageActions(el,kind,turnId=''){
  let bar=el.querySelector(':scope > .msg-actions');
  if(kind==='commentary'){bar?.remove();return}
  if(!bar){
    bar=document.createElement('div');
    bar.className=`msg-actions msg-actions-${kind}`;
    bar.setAttribute('data-i18n-ui','');
    if(kind==='user'){
      bar.innerHTML=`<button type="button" class="msg-action-btn" data-copy-message data-i18n-ui aria-label="Copy">${fastIcon('copy','msg-action-icon')}<span>Copy</span></button><button type="button" class="msg-action-btn" data-reuse-prompt data-i18n-ui aria-label="Reuse prompt">${fastIcon('rotateCcw','msg-action-icon')}<span>Reuse prompt</span></button>`;
    }else{
      bar.innerHTML=`<button type="button" class="msg-action-btn" data-copy-message data-i18n-ui aria-label="Copy">${fastIcon('copy','msg-action-icon')}<span>Copy</span></button><button type="button" class="msg-action-btn" data-fork-turn data-i18n-ui title="Fork into new chat" aria-label="Fork into new chat">${fastIcon('gitBranch','msg-action-icon')}<span>Fork</span></button>`;
    }
    el.append(bar);
  }
  const forkBtn=bar.querySelector('[data-fork-turn]');
  if(forkBtn){
    const resolvedTurnId=turnId||el.closest('[data-turn-id]')?.dataset.turnId||'';
    forkBtn.hidden=!resolvedTurnId||resolvedTurnId==='optimistic'||activeTurnId()===resolvedTurnId;
  }
  updateMessageMeta(bar,el,kind,turnId);
}
function renderSideTasks(){const list=$('#sideTaskList');if(!list)return;list.innerHTML='';for(const task of state.sideTasks.values()){const button=document.createElement('button');button.type='button';button.className='side-task-card';button.dataset.threadId=task.threadId;const st=task.status||'running';button.innerHTML=`${codexIcon('messageSquare')}<span class="side-task-copy"><strong>${escapeHtml(task.agentPath||task.model||'Side task')}</strong><small>${escapeHtml(task.message||task.prompt||task.threadId)}</small></span><span class="side-task-status ${escapeHtml(st)}" data-i18n-ui>${escapeHtml(st)}</span>`;button.onclick=async()=>{button.disabled=true;button.setAttribute('aria-busy','true');await openThread(task.threadId,{id:task.threadId,name:task.agentPath||task.model||'Side task',preview:task.prompt||task.message||'',cwd:state.active?.cwd||state.config.defaultCwd,source:'local',sideTask:true});if(button.isConnected){button.disabled=false;button.removeAttribute('aria-busy')}};list.append(button)}if(!state.sideTasks.size)list.innerHTML='<div class="side-task-empty">Side tasks started by this chat will appear here.</div>';const summary=$('#summarySideTasks');if(summary)summary.textContent=state.sideTasks.size?`${state.sideTasks.size} side task${state.sideTasks.size===1?'':'s'}`:'No side tasks'}
function upsertItem(item,turnId,root=$('#conversation'),live=true,steering){
  if(item.type==='reasoning'){
    const previous=state.activityItems.get(turnId)?.get(String(item.id));
    item={...item,
      summary:joinActivityText(item.summary).trim()?item.summary:previous?.summary,
      content:joinActivityText(item.content).trim()?item.content:previous?.content,
    };
    if(!summarizeActivity(item).active&&!activityOutput(item)){
      const group=state.turns.get(turnId)?.querySelector(`[data-item-id="${CSS.escape(String(item.id))}"]`)?.closest('[data-agent-activity-group]');
      group?.remove();
      state.activityItems.get(turnId)?.delete(String(item.id));
      syncWorkedForDivider(turnId);
      return;
    }
  }
  root.querySelector('#emptyState')?.remove();
  root.querySelector(':scope > [data-notice]')?.remove();
  let el=state.items.get(item.id),row;
  if(item.type==='userMessage'&&item.legacyId){
    const legacy=state.items.get(item.legacyId);
    if(legacy?.dataset.userTurnId===turnId){
      if(el&&el!==legacy)el.remove();
      state.items.delete(item.legacyId);
      state.items.set(item.id,legacy);
      el=legacy;
    }
  }
  if(!el&&item.type==='userMessage'){
    el=claimOptimisticUser(item,root);
    if(el)el.dataset.userTurnId=turnId;
  }
  if(!el&&item.type==='agentMessage')el=claimEquivalentAgentMessage(item,turnId);if(!el){
    if(item.type==='userMessage'){el=document.createElement('article');el.className='turn user-turn';if(String(item.id).startsWith('local-'))el.dataset.optimisticUser='true';el.innerHTML='<div class="user-message"></div>';placeUserMessage(el,turnId,root,steering)}
    else if(item.type==='agentMessage'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.innerHTML='<div class="message-text"></div>';placeAgentMessage(el,item,timeline)}
    else if(item.type==='imageGeneration'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.className='assistant-generated-image';timeline.querySelector('.turn-event-stream').append(el)}
    else if(item.type==='contextCompaction'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.className='context-compaction-notice';el.dataset.i18nUi='';el.innerHTML=`<span class="context-compaction-icon" aria-hidden="true">${fastIcon('refreshCw')}</span><span>${escapeHtml(t('Context automatically compacted'))}</span>`;timeline.querySelector('.turn-event-stream').append(el)}
    else if(['commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall','subAgentActivity','webSearch','reasoning','plan','imageView'].includes(item.type)){const id=activityItemId(item);el=ensureActivity(turnId,root,id,item.type==='imageView'||item.type==='reasoning');row=addActivity(item,el,id)}
    else return;
    if(item.type==='userMessage'||item.type==='agentMessage'||item.type==='imageGeneration'||item.type==='contextCompaction')state.items.set(item.id,el);
  }
  if(item.type==='userMessage'){
    if(steering!==undefined&&steering!==(el.parentElement!==root))placeUserMessage(el,turnId,root,steering);
    const rawText=textFromInput(item.content);
    el.dataset.rawText=rawText;
    if(typeof item.claimText==='string')el.dataset.claimText=item.claimText;
    else delete el.dataset.claimText;
    const msgEl=el.querySelector('.user-message');
    const cwd=imageCwd(item);
    const imagesHtml=renderItemImages(item,{cwd,className:'message-image-grid user-message-images'});
    const imgKey=userImageKey(item,cwd);
    el.dataset.imageKey=imgKey;
    let imgWrap=el.querySelector(':scope > .user-message-images');
    if(imagesHtml){
      if(!imgWrap||imgWrap.dataset.imageKey!==imgKey){
        const tmp=document.createElement('div');
        tmp.innerHTML=imagesHtml;
        const nextWrap=tmp.firstElementChild;
        nextWrap.dataset.imageKey=imgKey;
        if(imgWrap)imgWrap.replaceWith(nextWrap);
        else msgEl.before(nextWrap);
      }
    }else{
      imgWrap?.remove();
    }
    msgEl.hidden=!rawText;
    if(rawText)renderUserMessageNode(msgEl,rawText);
    else msgEl.replaceChildren();
    const tMeta=state.turnMeta.get(turnId);
    const itemMs=normalizeEpochMs(item.startedAtMs||item.completedAtMs);
    if(itemMs)stampMessageTime(el,itemMs,false);
    else if(tMeta?.startedAtMs)stampMessageTime(el,tMeta.startedAtMs,false);
    else if(live||String(item.id).startsWith('local-'))stampMessageTime(el,Date.now(),true);
    ensureMessageActions(el,'user',turnId);
    if(live&&root===$('#conversation'))syncDateDividers();
    renderComposerTelemetry();
    renderTurnMinimap();
  }
  if(item.type==='agentMessage'){
    const timeline=ensureTurnTimeline(turnId,root),body=el.querySelector('.message-text'),text=agentMessageText(item,body.dataset.raw??''),cwd=imageCwd(item);
    placeAgentMessage(el,item,timeline);
    body.dataset.raw=text;
    maybeLoadKatex(text);
    body.innerHTML=renderAssistantMarkdown(text,{cwd})+renderItemImages(item,{cwd,className:'message-image-grid structured-message-images',excludeText:text});
    const tMeta=state.turnMeta.get(turnId);
    const itemMs=normalizeEpochMs(item.completedAtMs||item.startedAtMs);
    if(itemMs)stampMessageTime(el,itemMs,false);
    else if(tMeta?.completedAtMs||tMeta?.startedAtMs)stampMessageTime(el,tMeta.completedAtMs||tMeta.startedAtMs,false);
    else if(live&&item.status&&item.status!=='inProgress')stampMessageTime(el,Date.now(),true);
    ensureMessageActions(el,item.phase==='commentary'?'commentary':'assistant',turnId);
    if(item.phase!=='commentary')syncTurnMessageMeta(turnId);
    syncWorkedForDivider(turnId);
  }
  if(item.type==='imageGeneration'){const html=renderItemImages(item,{cwd:imageCwd(item),className:'generated-image-grid'});el.innerHTML=html||`<div class="generated-image-pending ${item.status==='inProgress'?'loading-shimmer':''}">${item.status==='failed'?'Image generation failed':'Generating image'}</div>`}
  if(item.type==='fileChange'){for(const ch of item.changes||[]){const path=ch.path||ch.filePath||'Changed file';state.changes.set(path,ch)}if(live){syncTurnReviewFromItems(turnId);renderChanges()}}
  if(item.type==='collabAgentToolCall'||item.type==='subAgentActivity')updateSideTasks(item)
  if(live){
    if(row){syncTurnMessageMeta(turnId);renderComposerTelemetry();scheduleTraceRender()}
    if(conversationView==='chat')scrollBottom();
  }
  return row||el;
}
function activityGroupExpansionKey(activity){const threadId=state.active?.id,turnId=activity.closest('[data-turn-id]')?.dataset.turnId,anchor=activity.dataset.activityGroupAnchor;return threadId&&turnId&&anchor?`codex-webui-activity-group:${threadId}:${turnId}:${anchor}`:null}
function savedActivityGroupExpansion(activity){const key=activityGroupExpansionKey(activity),saved=key&&lsGet(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityGroupOpen(activity,open,persist=false){const button=activity.querySelector('.activity-summary'),items=activity.querySelector('.activity-items');button.classList.toggle('open',open);items.classList.toggle('open',open);if(persist&&open)revealScene(items);if(persist&&!activity.classList.contains('single')){const key=activityGroupExpansionKey(activity);if(key)lsSetBoundedActivity('codex-webui-activity-group:',key,open?'open':'closed')}}
function createActivityGroup(stream,itemId,standalone=false){
  const activity=document.createElement('div');
  activity.className='activity-group active';
  activity.dataset.agentActivityGroup='';
  activity.dataset.activityGroupAnchor=String(itemId||'activity');
  if(standalone)activity.dataset.standalone='true';
  activity.innerHTML=`<button class="activity-summary open"><span class="activity-summary-icon" aria-hidden="true"></span><span class="activity-summary-copy loading-shimmer">Working</span>${icons.chevron}</button><div class="activity-items open"></div>`;
  activity.querySelector('.activity-summary').onclick=()=>setActivityGroupOpen(activity,!activity.querySelector('.activity-summary').classList.contains('open'),true);
  stream.append(activity);
  return activity;
}
function ensureActivity(turnId,root,itemId,standalone=false){const turn=ensureTurnTimeline(turnId,root),stream=turn.querySelector('.turn-event-stream'),existing=itemId?turn.querySelector(`[data-item-id="${CSS.escape(String(itemId))}"]`)?.closest('[data-agent-activity-group]'):null;if(existing)return existing;let activity=standalone?null:state.activities.get(turnId);if(!activity?.isConnected||activity.parentElement!==stream||stream.lastElementChild!==activity||activity.dataset.standalone==='true'){activity=createActivityGroup(stream,itemId,standalone);state.activities.set(turnId,activity)}if(!state.activityItems.has(turnId))state.activityItems.set(turnId,new Map);return activity}
function joinActivityText(value){if(typeof value==='string')return value;if(Array.isArray(value))return value.filter(part=>typeof part==='string').join('\n');return''}
function safeJsonString(value,maxLen=16000){
  let str;
  if(typeof value==='string')str=value;
  else{
    try{str=JSON.stringify(value,null,2)}catch{str=String(value)}
  }
  return str.length>maxLen?str.slice(0,maxLen)+'\n…':str;
}
function activityOutput(item){
  if(item.type==='reasoning')return joinActivityText(item.summary).trim()||joinActivityText(item.content).trim();
  if(item.type==='mcpToolCall'||item.type==='dynamicToolCall'){
    const sections=[];
    if(item.error){
      const errText=typeof item.error==='string'
        ? item.error
        : [item.error.code!=null?`[${item.error.code}]`:'',item.error.message||safeJsonString(item.error,4000),item.error.data!=null?safeJsonString(item.error.data,4000):''].filter(Boolean).join(' ');
      sections.push(`Error:\n${errText}`);
    }
    if(item.arguments!==undefined&&item.arguments!==null){
      sections.push(`Arguments:\n${safeJsonString(item.arguments,8000)}`);
    }
    if(item.result!==undefined&&item.result!==null){
      sections.push(`Result:\n${safeJsonString(item.result,16000)}`);
    }
    if(sections.length)return sections.join('\n\n');
  }
  const output=item.aggregatedOutput??item.output?.aggregatedOutput??item.output;
  if(typeof output==='string')return output;
  if(Array.isArray(output))return output.join('\n');
  return joinActivityText(item.content)||(item.result?safeJsonString(item.result,16000):'');
}
function commandText(item){return item.command||(item.commandActions||[]).map(action=>action?.command).filter(Boolean).join('\n')||''}
function commandExitCode(item){return item.exitCode??item.output?.exitCode}
function commandFooter(item,data){if(data.active)return{label:'',icon:''};if(item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled')return{label:'Stopped',icon:''};const exitCode=commandExitCode(item);if(data.tone==='error')return{label:exitCode==null?'Failed':`Exit code ${exitCode}`,icon:''};return{label:'Success',icon:icons.check}}
function renderCommandShell(out,item,data){if(out.dataset.outputKind!=='command'){out.dataset.outputKind='command';out.className='activity-output command-shell-wrap';out.innerHTML='<div class="command-shell"><div class="command-shell-body"><div class="command-shell-command"><span aria-hidden="true">$</span><code></code></div><div class="command-shell-output"><pre></pre></div></div><div class="command-shell-footer"><button type="button" class="command-shell-copy" data-i18n-ui>Copy output</button><span class="command-shell-status"></span></div></div>'}const output=activityOutput(item),cmd=commandText(item),pre=out.querySelector('.command-shell-output pre'),footer=commandFooter(item,data),copyBtn=out.querySelector('.command-shell-copy');out.querySelector('.command-shell-command code').textContent=cmd;pre.textContent=output||'';pre.dataset.emptyLabel=data.active?'':'No output';if(!output&&!data.active)pre.innerHTML='<span data-i18n-ui>No output</span>';pre.classList.toggle('empty',!output);if(copyBtn){copyBtn.hidden=!output&&!cmd;copyBtn.onclick=e=>{e.stopPropagation();const val=output||cmd;copyTextWithFallback(val).then(ok=>{clearTimeout(copyButtonTimers.get(copyBtn));copyButtonTimers.set(copyBtn,setTimeout(()=>{if(!copyBtn.isConnected)return;delete copyBtn.dataset.copied;copyBtn.textContent='Copy output'},1500));copyBtn.dataset.copied=String(ok);copyBtn.textContent=ok?'Copied':'Copy failed'})}}const statusEl=out.querySelector('.command-shell-status');if(statusEl)statusEl.innerHTML=`${footer.icon}<span data-i18n-ui>${escapeHtml(footer.label||'')}</span>`}
function inlineFileChangeDiff(change){const raw=unifiedDiffFromFileChanges([change]),review=parseUnifiedDiff(raw);if(!review.hasChanges){const diff=change.diff||change.unified_diff||'';return diff?`<pre>${escapeHtml(diff)}</pre>`:''}return `<div class="file-change-inline-diff">${review.files.flatMap(file=>file.hunks.map(hunk=>`<div class="file-change-inline-hunk"><div class="review-hunk-head">${escapeHtml(hunk.header)}</div><div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div></div>`)).join('')}</div>`}
function renderFileChangeOutput(out,item,data){out.dataset.outputKind='file-change';out.className='activity-output file-change-output';const changes=item.changes||[],legacy=activityOutput(item);if(!changes.length){out.innerHTML=`<div class="file-change-progress ${data.active?'loading-shimmer':''}">${escapeHtml(legacy||(data.active?'Waiting for patch details…':'No patch details'))}</div>`;return}out.innerHTML=changes.map(change=>{const path=change.path||change.filePath||'Changed file',movePath=change.move_path||change.kind?.move_path||'',kind=typeof change.kind==='string'?change.kind:change.kind?.type||'update',display=movePath?`${shortPath(path)} → ${shortPath(movePath)}`:shortPath(path);return `<section class="file-change-output-item"><div class="file-change-output-head">${codexIcon('fileDiff')}<span>${escapeHtml(display)}</span><small>${escapeHtml(kind)}</small></div>${inlineFileChangeDiff(change)}</section>`}).join('')}
function isExplorationActivity(item,data=summarizeActivity(item)){return item.type==='commandExecution'&&['read','search','list'].includes(data.category)}
function renderActivityOutput(out,item,data){if(item.type==='imageView'){out.dataset.outputKind='image';out.className='activity-output activity-image-output';out.innerHTML=renderItemImages(item,{cwd:imageCwd(item),className:'activity-image-grid'})||'<div class="message-image-unavailable" data-i18n-ui>Image unavailable</div>';return}if(item.type==='commandExecution'&&data.category==='command'){renderCommandShell(out,item,data);return}if(item.type==='fileChange'){renderFileChangeOutput(out,item,data);return}if(item.type==='reasoning'){const text=activityOutput(item);out.dataset.outputKind='reasoning';out.className='activity-output reasoning-output message-text';out.dataset.raw=text;maybeLoadKatex(text);out.innerHTML=text?renderAssistantMarkdown(text,{cwd:imageCwd(item)}):'';return}out.dataset.outputKind='plain';out.className='activity-output';out.textContent=isExplorationActivity(item,data)?'':activityOutput(item)||''}
function activityItemExpansionKey(row){const threadId=state.active?.id,turnId=row.closest('[data-turn-id]')?.dataset.turnId,itemId=row.dataset.itemId;return threadId&&turnId&&itemId?`codex-webui-activity-item:${threadId}:${turnId}:${itemId}`:null}
function savedActivityItemExpansion(row){const key=activityItemExpansionKey(row),saved=key&&lsGet(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityExpanded(row,expanded,persist=false){
  row.classList.toggle('expanded',expanded);
  row.setAttribute('aria-expanded',String(expanded));
  const out=row.nextElementSibling;
  if(expanded&&out?.dataset.lazyOutput==='true'){
    const turnId=row.closest('[data-turn-id]')?.dataset.turnId;
    const item=state.activityItems.get(turnId)?.get(row.dataset.itemId);
    if(item){delete out.dataset.lazyOutput;renderActivityOutput(out,item,summarizeActivity(item))}
  }
  if(persist&&expanded)revealScene(out);
  if(persist){const key=activityItemExpansionKey(row);if(key)lsSetBoundedActivity('codex-webui-activity-item:',key,expanded?'open':'closed')}
}
function motionIcon(name){return `<span class="activity-motion" data-animation="${name}"></span>`}
const motionRequests=new WeakMap();
async function mountMotion(row,name){
  const holder=row.querySelector('.activity-motion');
  if(!holder)return;
  if(reducedMotion.matches){stopMotion(row);return}
  if(holder.dataset.mountedAnimation===name&&state.motion.has(row))return;
  state.motion.get(row)?.destroy();
  state.motion.delete(row);
  const owner={};
  motionRequests.set(row,owner);
  const current=()=>holder.isConnected&&motionRequests.get(row)===owner;
  try{
    const lottieLib=await ensureLottieLoaded();
    if(!current()||!lottieLib){if(current())holder.innerHTML=fastIcon('loaderCircle','motion-fallback');return}
    let dataPromise=motionDataCache.get(name);
    if(!dataPromise){
      dataPromise=fetch(withBase(`/assets/codex-motion/${name}.json`)).then(response=>response.json()).catch(err=>{motionDataCache.delete(name);throw err});
      motionDataCache.set(name,dataPromise);
    }
    const data=await dataPromise;
    if(!current())return;
    if(reducedMotion.matches){stopMotion(row);return}
    holder.replaceChildren();
    holder.dataset.mountedAnimation=name;
    const animation=lottieLib.loadAnimation({container:holder,renderer:'svg',loop:true,autoplay:!row.closest('.waiting-approval'),
      animationData:data,rendererSettings:{preserveAspectRatio:'xMidYMid meet'}});
    state.motion.set(row,animation);
  }catch{if(current())holder.innerHTML=fastIcon('loaderCircle','motion-fallback')}
}
function activityIconName(item,data=summarizeActivity(item)){if(item.type==='reasoning')return null;if(data.tone==='error')return'triangleAlert';if(item.type==='fileChange')return'fileDiff';if(data.category==='image')return'image';if(data.category==='read')return'file';if(data.category==='search'||item.type==='webSearch')return'search';if(data.category==='list')return'list';if(data.category==='command')return'terminal';return'wrench'}
function stopMotion(row,tone){motionRequests.delete(row);const animation=state.motion.get(row);animation?.destroy();state.motion.delete(row);const holder=row.querySelector('.activity-motion'),turnId=row.closest('[data-turn-id]')?.dataset.turnId,item=state.activityItems.get(turnId)?.get(row.dataset.itemId),data=item?summarizeActivity(item):{tone};if(!holder)return;const icon=activityIconName(item||{},data);holder.innerHTML=icon?codexIcon(icon):''}
function activityItemId(item){return String(item.id||item.callId||item.requestId||`${item.type}-${Date.now()}`)}
function joinActivityParts(parts){return parts.length<2?parts[0]||'Worked':`${parts.slice(0,-1).join(', ')} and ${parts.at(-1)}`}
reducedMotion.addEventListener('change',()=>{
  for(const row of document.querySelectorAll('.activity-item.active')){
    const holder=row.querySelector('.activity-motion');if(!holder)continue;
    if(reducedMotion.matches)stopMotion(row);else if(!row.closest('.waiting-approval'))mountMotion(row,holder.dataset.animation);
  }
  for(const entry of Object.values(terminalStates))if(entry.term)entry.term.options.cursorBlink=!reducedMotion.matches;
});
function completedActivitySummary(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),commands=summaries.filter(({item,data})=>item.type==='commandExecution'&&data.category==='command').length,explored=summaries.some(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error'),edits=summaries.filter(({item,data})=>item.type==='fileChange'&&data.tone!=='error').reduce((count,{item})=>count+Math.max(1,item.changes?.length||0),0),web=summaries.some(({item,data})=>item.type==='webSearch'&&data.tone!=='error'),images=summaries.some(({data})=>data.category==='image'&&data.tone!=='error'),failed=summaries.some(({data})=>data.tone==='error'),parts=[],add=(leading,following)=>parts.push(parts.length?following:leading);if(edits)add(edits===1?'Edited a file':'Edited files',edits===1?'edited a file':'edited files');if(explored)add('Read files','read files');if(commands)add(commands===1?'Ran a command':'Ran commands',commands===1?'ran a command':'ran commands');if(web)add('Searched the web','searched the web');if(images)add('Viewed images','viewed images');if(!parts.length&&failed)return'Activity failed';return joinActivityParts(parts)}
function completedActivityPrimaryItem(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),find=predicate=>summaries.find(predicate)?.item;return find(({item,data})=>item.type==='fileChange'&&data.tone!=='error')||find(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error')||find(({data})=>data.category==='command'&&data.tone!=='error')||find(({item,data})=>item.type==='webSearch'&&data.tone!=='error')||find(({data})=>data.category==='image'&&data.tone!=='error')||items.find(item=>summarizeActivity(item).tone==='error')||items[0]}
function setActivitySummaryIcon(activity,item){const holder=activity.querySelector('.activity-summary-icon'),icon=item&&activityIconName(item);if(holder){holder.hidden=!icon;holder.innerHTML=icon?codexIcon(icon):''}}
function commandRowSummary(item,data,expanded){if(data.active)return data.label;const interrupted=item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled',command=commandText(item);if(expanded)return interrupted?'Stopped command':'Ran command';return`${interrupted?'Stopped':'Ran'}${command?` ${command}`:' command'}`}
function updateCommandRowSummary(row,item,data,expanded=row.classList.contains('expanded')){const summary=row.querySelector('.activity-name');if(summary)summary.textContent=commandRowSummary(item,data,expanded)}
function updateActivitySummary(activity){const turn=activity.closest('[data-turn-id]'),turnId=turn?.dataset.turnId,allItems=state.activityItems.get(turnId),rows=[...activity.querySelectorAll('.activity-item')],items=rows.map(row=>allItems?.get(row.dataset.itemId)).filter(Boolean),summary=activity.querySelector('.activity-summary-copy');if(!turn||!summary)return;activity.classList.toggle('single',items.length===1);const activeItem=items.findLast?.(item=>summarizeActivity(item).active)||[...items].reverse().find(item=>summarizeActivity(item).active),savedOpen=savedActivityGroupExpansion(activity);if(activeItem){const data=summarizeActivity(activeItem);setActivitySummaryIcon(activity,activeItem);summary.textContent=data.label;summary.classList.add('loading-shimmer');activity.classList.add('active');setActivityGroupOpen(activity,items.length===1||(savedOpen??true))}else{setActivitySummaryIcon(activity,completedActivityPrimaryItem(items));summary.textContent=completedActivitySummary(items);summary.classList.remove('loading-shimmer');activity.classList.remove('active');setActivityGroupOpen(activity,items.length===1||(savedOpen??false))}syncWorkedForDivider(turnId)}
function addActivity(item,activity,id=activityItemId(item)){const data=summarizeActivity(item),turn=activity.closest('[data-turn-id]'),turnId=turn.dataset.turnId,items=state.activityItems.get(turnId)||new Map,box=activity.querySelector('.activity-items');items.set(id,item);state.activityItems.set(turnId,items);let row=box.querySelector(`[data-item-id="${CSS.escape(id)}"]`);if(!row){row=document.createElement('div');row.className='activity-item entering';row.dataset.itemId=id;box.append(row);const out=document.createElement('div');out.className='activity-output';box.append(out)}const imageView=item.type==='imageView',reasoning=item.type==='reasoning',command=item.type==='commandExecution'&&data.category==='command',fileChange=item.type==='fileChange',wasActive=row.dataset.activityWasActive==='true',savedExpanded=savedActivityItemExpansion(row),existingExpanded=row.dataset.expansionInitialized?row.classList.contains('expanded'):imageView,expanded=reasoning?(data.active?true:wasActive?false:(savedExpanded??existingExpanded)):(savedExpanded??existingExpanded);row.dataset.expansionInitialized='true';row.dataset.activityWasActive=String(data.active);row.className=`activity-item ${command?'command-activity ':''}${reasoning?'reasoning-activity ':''}${imageView?'image-activity ':''}${fileChange?'file-change-activity ':''}${data.active?'active':'settled'} ${data.tone}`;const reuseMotion=data.active&&!command&&!reasoning&&row.querySelector('.activity-motion')?.dataset.mountedAnimation===data.animation&&state.motion.has(row);if(command){state.motion.get(row)?.destroy();state.motion.delete(row);row.innerHTML=`<span class="activity-command-icon">${icons.terminal}</span><div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}">${escapeHtml(commandRowSummary(item,data,expanded))}</div></div><span class="activity-command-chevron">${icons.chevron}</span>`}else if(reasoning){state.motion.get(row)?.destroy();state.motion.delete(row);row.innerHTML=`<div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}">${escapeHtml(data.label)}</div></div><span class="activity-reasoning-chevron">${icons.chevron}</span>`}else if(reuseMotion){const detail=shortPath(data.detail||'');const nameEl=row.querySelector('.activity-name');if(nameEl){nameEl.className=`activity-name ${data.active?'loading-shimmer':''}`;nameEl.innerHTML=`<span class="activity-label">${escapeHtml(data.label)}</span>${detail?` <span class="activity-detail">${escapeHtml(detail)}</span>`:''}`}}else{const detail=shortPath(data.detail||'');row.innerHTML=`${motionIcon(data.animation)}<div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}"><span class="activity-label">${escapeHtml(data.label)}</span>${detail?` <span class="activity-detail">${escapeHtml(detail)}</span>`:''}</div></div><span class="activity-result">${fileChange?icons.chevron:''}</span>`}const out=row.nextElementSibling;const lazyEligible=!expanded&&(reasoning||fileChange||activityOutput(item).length>4096);if(!lazyEligible){delete out.dataset.lazyOutput;renderActivityOutput(out,item,data)}else{out.dataset.lazyOutput='true';if(out.childElementCount||out.textContent)out.replaceChildren()}const reasoningOutput=reasoning&&!!activityOutput(item),expandable=imageView||command||fileChange||(reasoning&&!data.active&&reasoningOutput)||(!reasoning&&!isExplorationActivity(item,data)&&!!activityOutput(item));if(reasoning&&data.active&&reasoningOutput){row.removeAttribute('role');row.removeAttribute('aria-expanded');row.tabIndex=-1;row.classList.add('expanded');if(out.dataset.lazyOutput==='true'){delete out.dataset.lazyOutput;renderActivityOutput(out,item,data)}}else if(expandable){row.setAttribute('role','button');row.tabIndex=0;setActivityExpanded(row,expanded)}else{row.removeAttribute('role');row.removeAttribute('aria-expanded');row.tabIndex=-1;row.classList.remove('expanded')}row.onclick=expandable?()=>{const next=!row.classList.contains('expanded');setActivityExpanded(row,next,true);if(command)updateCommandRowSummary(row,item,data,next)}:null;row.onkeydown=expandable?event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();row.click()}}:null;if(!command&&!reasoning&&!reuseMotion){if(data.active)mountMotion(row,data.animation);else stopMotion(row,data.tone)}updateActivitySummary(activity);return row}
function diffForTurn(turnId){return state.turnDiffs.get(turnId)||null}
function recordTurnReview(turnId,raw,source='fileChange'){if(!turnId||!raw)return null;const existing=state.turnDiffs.get(turnId);if(source!=='native'&&existing?.source==='native')return existing;const review=parseUnifiedDiff(raw);if(!review.hasChanges)return null;review.turnId=turnId;review.raw=raw;review.source=source;state.turnDiffs.set(turnId,review);state.activeReview=review;$('#reviewTab').hidden=false;syncTurnEditedFilesCard(turnId);renderChanges();return review}
function syncTurnReviewFromItems(turnId){const items=state.activityItems.get(turnId),changes=items?[...items.values()].flatMap(item=>item?.type==='fileChange'&&Array.isArray(item.changes)?item.changes:[]):[],raw=unifiedDiffFromFileChanges(changes,{cwd:state.active?.cwd||state.config.defaultCwd||''});if(raw)recordTurnReview(turnId,raw)}
function syncTurnEditedFilesCard(turnId){
  if(!turnId)return;
  const turn=state.turns.get(turnId);
  if(!turn?.isConnected)return;
  let slot=turn.querySelector(':scope > .turn-edited-files-slot');
  if(!slot){
    slot=document.createElement('div');
    slot.className='turn-edited-files-slot';
    const outcomeSlot=turn.querySelector(':scope > .turn-outcome-slot');
    if(outcomeSlot)outcomeSlot.before(slot);else turn.append(slot);
  }
  const review=diffForTurn(turnId);
  if(!review?.hasChanges){
    if(slot.childElementCount)slot.replaceChildren();
    return;
  }
  const threadId=state.active?.id||'';
  const patchState=getReviewPatchState(review);
  const busy=reviewPatchInFlight.has(reviewPatchKey(threadId,turnId));
  const reverted=patchState==='reapply';
  const cwd=state.active?.cwd||state.config.defaultCwd||'';
  const card=document.createElement('section');
  card.className='turn-edited-files-card'+(reverted?' is-reverted':'');
  card.dataset.turnEditedFiles='';
  card.dataset.turnId=turnId;
  const head=document.createElement('header');
  head.className='turn-edited-files-head';
  const summary=document.createElement('div');
  summary.className='turn-edited-files-summary';
  const iconEl=document.createElement('span');
  iconEl.className='turn-edited-files-icon';
  iconEl.setAttribute('aria-hidden','true');
  iconEl.innerHTML=codexIcon('fileDiff');
  const meta=document.createElement('div');
  meta.className='turn-edited-files-meta';
  const titleRow=document.createElement('div');
  titleRow.className='turn-edited-files-title-row';
  const titleEl=document.createElement('span');
  titleEl.className='turn-edited-files-title';
  titleEl.textContent=review.fileCount===1?t('Edited {count} file',{count:1}):t('Edited {count} files',{count:review.fileCount});
  titleRow.append(titleEl);
  if(reverted){
    const badge=document.createElement('span');
    badge.className='turn-edited-files-badge';
    badge.textContent=t('Reverted');
    titleRow.append(badge);
  }
  const statsEl=document.createElement('div');
  statsEl.className='turn-edited-files-stats';
  statsEl.innerHTML=`<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`;
  meta.append(titleRow,statsEl);
  summary.append(iconEl,meta);
  const actions=document.createElement('div');
  actions.className='turn-edited-files-actions';
  const undoBtn=document.createElement('button');
  undoBtn.type='button';
  undoBtn.className='turn-edited-files-undo'+(reverted?' is-reapply':'');
  undoBtn.dataset.undoTurn=turnId;
  undoBtn.disabled=busy||!threadId;
  const undoLabel=reverted?t('Reapply'):t('Undo');
  undoBtn.title=reverted?t('Reapply changes'):t('Undo changes');
  undoBtn.setAttribute('aria-label',undoBtn.title);
  undoBtn.innerHTML=`<span>${escapeHtml(undoLabel)}</span>${busy?fastIcon('loaderCircle','review-loading'):fastIcon(reverted?'redo':'undo')}`;
  undoBtn.onclick=()=>void applyReviewPatchForTurn(turnId,undoBtn);
  const reviewBtn=document.createElement('button');
  reviewBtn.type='button';
  reviewBtn.className='turn-edited-files-review';
  reviewBtn.dataset.reviewTurn=turnId;
  reviewBtn.textContent=t('View changes');
  reviewBtn.onclick=()=>openReviewPanel(diffForTurn(turnId));
  actions.append(undoBtn,reviewBtn);
  head.append(summary,actions);
  const list=document.createElement('div');
  list.className='turn-edited-files-list';
  const expanded=expandedEditedFilesTurns.has(turnId);
  const visibleFiles=expanded||review.files.length<=EDITED_FILES_COLLAPSE_LIMIT?review.files:review.files.slice(0,EDITED_FILES_COLLAPSE_LIMIT);
  for(const file of visibleFiles){
    const row=document.createElement('button');
    row.type='button';
    row.className='turn-edited-files-row';
    const parts=splitDisplayPath(file.path,cwd);
    const pathEl=document.createElement('span');
    pathEl.className='turn-edited-files-path';
    pathEl.setAttribute('data-i18n-ignore','');
    pathEl.title=parts.full;
    if(parts.dir){
      const dirEl=document.createElement('span');
      dirEl.className='dir';
      dirEl.textContent=parts.dir;
      pathEl.append(dirEl);
    }
    const nameEl=document.createElement('span');
    nameEl.className='name';
    nameEl.textContent=parts.name;
    pathEl.append(nameEl);
    const rowStats=document.createElement('span');
    rowStats.className='turn-edited-files-row-stats';
    rowStats.innerHTML=`<span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span>`;
    row.append(pathEl,rowStats);
    row.onclick=()=>openReviewPanel(diffForTurn(turnId),file.path);
    list.append(row);
  }
  card.append(head,list);
  if(review.files.length>EDITED_FILES_COLLAPSE_LIMIT){
    const toggle=document.createElement('button');
    toggle.type='button';
    toggle.className='turn-edited-files-more';
    toggle.textContent=expanded?t('Show less'):t('Show all {count} files',{count:review.files.length});
    toggle.onclick=()=>{
      if(expandedEditedFilesTurns.has(turnId))expandedEditedFilesTurns.delete(turnId);
      else expandedEditedFilesTurns.add(turnId);
      syncTurnEditedFilesCard(turnId);
    };
    card.append(toggle);
  }
  slot.replaceChildren(card);
  syncWorkedForDivider(turnId);
}
function syncAllTurnEditedFilesCards(){for(const turnId of state.turnDiffs.keys())syncTurnEditedFilesCard(turnId)}
function saveReviewPreferences(){lsSet('codex-webui-review-preferences',JSON.stringify(reviewPreferences))}
function reviewLineHtml(line){if(!line)return '<div class="review-line empty"><span class="review-sign"></span><code></code></div>';return `<div class="review-line ${line.type}"><span class="review-sign">${line.type==='add'?'+':line.type==='delete'?'−':' '}</span><code>${escapeHtml(line.text)}</code></div>`}
function reviewHunkHtml(hunk,mode=reviewPreferences.mode){if(mode==='split'){return `<div class="review-split-lines">${splitDiffHunk(hunk).map(row=>`<div class="review-split-row"><div class="review-side old">${reviewLineHtml(row.left)}</div><div class="review-side new">${reviewLineHtml(row.right)}</div></div>`).join('')}</div>`}return `<div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div>`}
function syncReviewControls(review){const patchState=getReviewPatchState(review);const has=!!review?.hasChanges;const busy=has&&reviewPatchInFlight.has(reviewPatchKey(state.active?.id,review?.turnId));const splitAllowed=innerWidth>1200;$('#reviewMode').disabled=!has||!splitAllowed;$('#reviewWrap').disabled=!has;$('#reviewExpand').disabled=!has;$('#reviewPatch').disabled=!has||!state.active?.id||!review?.turnId||busy;$('#reviewMode').title=!splitAllowed?'Unified':(reviewPreferences.mode==='unified'?'Switch to split diff':'Switch to unified diff');$('#reviewWrap').title=reviewPreferences.wrap?'Disable word wrap':'Enable word wrap';$('#reviewExpand').title=reviewPreferences.expanded?'Collapse all diffs':'Expand all diffs';$('#reviewPatch').title=patchState==='undo'?'Undo changes':'Reapply changes';$('#reviewPatch').innerHTML=busy?fastIcon('loaderCircle','review-loading'):fastIcon(patchState==='undo'?'undo':'redo')}
function renderChanges(force=false){
  const list=$('#changeList'),review=state.activeReview||[...state.turnDiffs.values()].at(-1)||null,reviewVisible=document.body.classList.contains('side-panel-open')&&!$('#reviewPanelContent').hidden;
  if(!force&&!reviewVisible){
    reviewPanelDirty=true;
    const count=review?.hasChanges?review.fileCount:state.changes.size;
    $('#changeCount').textContent=count;
    document.body.classList.remove('review-split-open');
    return;
  }
  reviewPanelDirty=false;
  const effectiveMode=innerWidth>1200?reviewPreferences.mode:'unified';
  document.body.classList.toggle('review-split-open',reviewVisible&&effectiveMode==='split'&&!!review?.hasChanges&&innerWidth>1200);
  list.dataset.mode=effectiveMode;list.classList.toggle('wrap',reviewPreferences.wrap);if(review?.hasChanges){$('#changeCount').textContent=review.fileCount;$('#changeSummary').textContent=`${review.fileCount} changed file${review.fileCount===1?'':'s'}`;$('#reviewStats').innerHTML=`<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`;list.innerHTML='';for(const file of review.files){const section=document.createElement('section');section.className='review-file';section.dataset.path=file.path;section.innerHTML=`<button class="review-file-head" aria-expanded="${reviewPreferences.expanded}">${fastIcon('chevronDown','review-chevron')}<span class="review-file-name">${escapeHtml(shortPath(file.path))}</span><span class="review-file-stats"><span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span></span></button><div class="review-hunks"${reviewPreferences.expanded?'':' hidden'}></div>`;const body=section.querySelector('.review-hunks');for(const hunk of file.hunks){const h=document.createElement('div');h.className='review-hunk';h.innerHTML=`<div class="review-hunk-head">${escapeHtml(hunk.header)}</div>${reviewHunkHtml(hunk,effectiveMode)}`;body.append(h)}section.querySelector('.review-file-head').onclick=e=>{const open=e.currentTarget.getAttribute('aria-expanded')==='true';e.currentTarget.setAttribute('aria-expanded',String(!open));body.hidden=open};list.append(section)}syncReviewControls(review);return}$('#reviewStats').textContent='';$('#changeCount').textContent=state.changes.size;$('#changeSummary').textContent=state.changes.size?`${state.changes.size} changed file${state.changes.size===1?'':'s'}`:'No changes yet';list.innerHTML='';for(const [path,ch] of state.changes){const el=document.createElement('div');el.className='change-item';el.innerHTML=`<div class="change-path">${icons.file}<span>${escapeHtml(shortPath(path))}</span></div><div class="change-stats"><span class="plus">+${ch.additions||0}</span> <span class="minus">−${ch.deletions||0}</span></div>`;list.append(el)}if(!state.changes.size)list.innerHTML='<div class="panel-empty">Changes made by Codex will appear here.</div>';syncReviewControls(null)}
async function applyReviewPatchForTurn(turnId){
  const review=diffForTurn(turnId)||state.activeReview;
  const targetTurnId=turnId||review?.turnId;
  const threadId=state.active?.id,generation=activeThreadSyncGeneration;
  const key=reviewPatchKey(threadId,targetTurnId);
  if(!targetTurnId||!threadId||!key||reviewPatchInFlight.has(key))return;
  const action=getReviewPatchState({turnId:targetTurnId});
  reviewPatchInFlight.add(key);
  syncTurnEditedFilesCard(targetTurnId);
  if(state.activeReview?.turnId===targetTurnId)syncReviewControls(state.activeReview);
  try{
    const response=await fetch(withBase('/api/review/patch'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({threadId,turnId:targetTurnId,action})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||t('Review patch failed'));
    setReviewPatchState(threadId,targetTurnId,action==='undo'?'reapply':'undo');
    if(generation===activeThreadSyncGeneration&&state.active?.id===threadId)toast(action==='undo'?t('Changes reverted'):t('Changes reapplied'));
  }catch(error){
    if(generation===activeThreadSyncGeneration&&state.active?.id===threadId)toast(error.message);
  }finally{
    reviewPatchInFlight.delete(key);
    if(generation===activeThreadSyncGeneration&&state.active?.id===threadId){
      syncTurnEditedFilesCard(targetTurnId);
      syncReviewControls(state.activeReview);
    }
  }
}
async function applyActiveReviewPatch(){return applyReviewPatchForTurn(state.activeReview?.turnId)}
function applyTerminalInteraction(p){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId);if(current?.type!=='commandExecution')return;let buffer=current.terminalInputBuffer||'',commands=[];for(const char of String(p.stdin||'')){if(char==='\r'||char==='\n'){const command=buffer.trim();if(command)commands.push(command);buffer='';continue}if(char==='\u0003'){buffer='';continue}if(char==='\b'||char==='\u007f'){buffer=buffer.slice(0,-1);continue}buffer+=char}const actions=[...(current.commandActions||[]),...commands.map(command=>({type:'unknown',command}))];upsertItem({...current,status:'inProgress',terminalInputBuffer:buffer,commandActions:actions},p.turnId)}

const pendingMessageDeltas=new Map();
let messageDeltaRaf=0;
let messageDeltaTimer=0;
let lastMessageFlushAt=0;
const MESSAGE_DELTA_MIN_INTERVAL_MS=32;
function flushMessageDeltas(){
  messageDeltaRaf=0;
  clearTimeout(messageDeltaTimer);messageDeltaTimer=0;
  lastMessageFlushAt=performance.now();
  for(const [itemId,entry] of pendingMessageDeltas){
    const el=state.items.get(itemId);
    const body=el?.querySelector('.message-text');
    if(!body)continue;
    const raw=body.dataset.raw||'';
    maybeLoadKatex(raw);
    const scrollPositions=[...body.querySelectorAll('pre.code-block code')].map(c=>c.scrollLeft);
    const existingImages=body.querySelector('.structured-message-images')?.outerHTML||'';
    const {prefix,tail}=splitStableMarkdownPrefix(raw);
    if(prefix){
      let cached=streamMarkdownCache.get(body);
      if(!cached||cached.prefix!==prefix||cached.cwd!==entry.cwd){
        cached={prefix,cwd:entry.cwd,prefixHtml:renderAssistantMarkdown(prefix,{cwd:entry.cwd})};
        streamMarkdownCache.set(body,cached);
      }
      body.innerHTML=cached.prefixHtml+renderAssistantMarkdown(tail,{cwd:entry.cwd})+existingImages;
    }else{
      streamMarkdownCache.delete(body);
      body.innerHTML=renderAssistantMarkdown(raw,{cwd:entry.cwd})+existingImages;
    }
    if(scrollPositions.some(v=>v>0)){
      const nextCodes=body.querySelectorAll('pre.code-block code');
      scrollPositions.forEach((left,i)=>{if(left>0&&nextCodes[i])nextCodes[i].scrollLeft=left});
    }
    if(el.dataset.localConversationCommentary===undefined)ensureMessageActions(el,'assistant');
  }
  pendingMessageDeltas.clear();
  const root=$('#conversation');
  if(!readingHistory){root.scrollTop=root.scrollHeight;syncScrollBottomButton(false)}
  else syncScrollBottomButton(true);
}
function scheduleMessageDeltaRender(itemId,cwd){
  pendingMessageDeltas.set(itemId,{cwd});
  if(messageDeltaRaf||messageDeltaTimer)return;
  const elapsed=performance.now()-lastMessageFlushAt;
  if(elapsed>=MESSAGE_DELTA_MIN_INTERVAL_MS){
    messageDeltaRaf=requestAnimationFrame(flushMessageDeltas);
  }else{
    messageDeltaTimer=setTimeout(()=>{messageDeltaTimer=0;if(!messageDeltaRaf)messageDeltaRaf=requestAnimationFrame(flushMessageDeltas)},MESSAGE_DELTA_MIN_INTERVAL_MS-elapsed);
  }
}
const pendingFileChangeDeltas=new Map();
let fileChangeDeltaRaf=0;
function flushFileChangeDeltas(){
  fileChangeDeltaRaf=0;
  for(const [,entry] of pendingFileChangeDeltas){
    upsertItem(entry.item,entry.turnId);
  }
  pendingFileChangeDeltas.clear();
}

function onNotification(method,p){
  if(method==='thread/status/changed'||method==='turn/started'||method==='turn/completed')updateSidebarThreadActivity(method,p);
  if(method==='thread/archived'||method==='thread/unarchived'||method==='thread/section/changed'){refreshThreadsSoon();return}
  if (p.threadId && p.threadId !== state.active?.id) {
    if (method === 'turn/completed') {
      maybeNotifyTaskCompleted(p);
      refreshThreadsSoon();
      return;
    }
    if (method === 'model/rerouted' && typeof p.toModel === 'string' && p.toModel.trim()) {
      const listed=state.threads.find(x=>x.id===p.threadId);
      if(listed)listed.model=p.toModel.trim();
      return;
    }
    if (method === 'serverRequest/resolved') {
      pendingThreadApprovals.delete(p.threadId);
      syncThreadWorkingRows(p.threadId,state.threads.find(x=>x.id===p.threadId)?.status);
      return;
    }
    if (method.startsWith('item/') || method.startsWith('turn/')) return;
  }
  resumeFollowingBeforeUpdate();
  if(method==='serverRequest/resolved'){
    const reqNum=Number(p.requestId);
    const matchedKey=state.requestCards.has(reqNum)?reqNum:p.requestId;
    const request=state.requestCards.get(matchedKey);
    if(request){
      request.card.remove();
      finishRequestCard(matchedKey,request.group,request.itemId);
      state.requestCards.delete(reqNum);
      state.requestCards.delete(p.requestId);
    }
    if(p.threadId){
      const hasMore=[...state.requestCards.values()].some(r=>r.threadId===p.threadId);
      if(!hasMore){pendingThreadApprovals.delete(p.threadId);syncThreadWorkingRows(p.threadId,state.threads.find(x=>x.id===p.threadId)?.status)}
    }
    return;
  }
  if(method==='account/updated')loadAccount(true);
  else if(method==='account/rateLimits/updated'&&(!p.rateLimits?.limitId||p.rateLimits.limitId==='codex'))scheduleAccountUsageRefresh();
  else if(method==='thread/started'){if(p.thread?.id){addStartedThread(p.thread);renderThreads()}}
  else if(method==='thread/name/updated'){
    const listed=state.threads.find(x=>x.id===p.threadId);
    if(listed)listed.name=p.name;
    if(p.name&&Object.hasOwn(customThreadTitles,p.threadId)){delete customThreadTitles[p.threadId];saveCustomThreadTitles()}
    renderThreads();
    if(p.threadId===state.active?.id){state.active.name=p.name;renderHeader()}
  }
  else if(method==='thread/settings/updated'){
    const settings=p.threadSettings||{};
    const nextModel=typeof settings.model==='string'&&settings.model.trim()?settings.model.trim():undefined;
    const nextEffort=typeof settings.effort==='string'&&settings.effort.trim()?settings.effort.trim():(settings.effort===null?null:undefined);
    const listed=state.threads.find(x=>x.id===p.threadId);
    if(listed){
      if(nextModel!==undefined)listed.model=nextModel;
      if(nextEffort!==undefined)listed.reasoningEffort=nextEffort;
    }
    if(p.threadId===state.active?.id&&!state.modelDirtyForThread){
      if(nextModel!==undefined)state.active.model=nextModel;
      if(nextEffort!==undefined)state.active.reasoningEffort=nextEffort;
      syncSelectedModelFromContext();
    }
  }
  else if(method==='model/rerouted'){
    if(typeof p.toModel==='string'&&p.toModel.trim()){
      const targetModel=p.toModel.trim();
      const listed=state.threads.find(x=>x.id===p.threadId);
      if(listed)listed.model=targetModel;
      if(p.threadId===state.active?.id){
        state.active.model=targetModel;
        state.modelDirtyForThread=false;
        syncSelectedModelFromContext();
        toast(t('Model rerouted: {from} → {to}',{from:p.fromModel||'',to:p.toModel}));
      }
    }
  }
  else if(method==='turn/started'){if(p.turn?.id)recordTurnMeta({...p.turn,startedAtMs:normalizeEpochMs(p.turn.startedAtMs||p.turn.startedAt)||Date.now()});if(state.active&&(!p.threadId||p.threadId===state.active.id))setActiveTurnId(p.turn?.id||'');scrollBottom();scheduleActiveThreadSync(0)}
  else if(method==='item/started')upsertItem({...p.item,status:'inProgress'},p.turnId);
  else if(method==='item/completed'){
    let itemToUpsert=p.item;
    if(p.item?.id){
      const idStr=String(p.item.id),deltaKey=`${p.turnId}\0${idStr}`;
      pendingMessageDeltas.delete(p.item.id);
      pendingFileChangeDeltas.delete(deltaKey);
      const pendingReasoning=pendingReasoningDeltas.get(deltaKey);
      if(pendingReasoning){
        pendingReasoningDeltas.delete(deltaKey);
        if(p.item.type==='reasoning'){
          itemToUpsert={
            ...p.item,
            summary:joinActivityText(p.item.summary).trim()?p.item.summary:pendingReasoning.item?.summary,
            content:joinActivityText(p.item.content).trim()?p.item.content:pendingReasoning.item?.content,
          };
        }
      }
      const completedBody=state.items.get(p.item.id)?.querySelector?.('.message-text');
      if(completedBody)streamMarkdownCache.delete(completedBody);
    }
    const status=['failed','declined','interrupted','cancelled','canceled'].includes(itemToUpsert?.status)?itemToUpsert.status:'completed';
    upsertItem({...itemToUpsert,status},p.turnId);
  }
  else if(method==='item/agentMessage/delta'){
    if(typeof p.delta!=='string'||!p.itemId)return;
    let el=state.items.get(p.itemId);
    if(!el){upsertItem({id:p.itemId,type:'agentMessage',text:''},p.turnId);el=state.items.get(p.itemId)}
    const body=el?.querySelector('.message-text');
    if(!body)return;
    body.dataset.raw=(body.dataset.raw||'')+p.delta;
    scheduleMessageDeltaRender(p.itemId,imageCwd());
  }
  else if(method==='item/reasoning/summaryPartAdded')upsertReasoningDelta(p,null);
  else if(method==='item/reasoning/summaryTextDelta')upsertReasoningDelta(p,'summary');
  else if(method==='item/reasoning/textDelta')upsertReasoningDelta(p,'content');
  else if(method==='item/commandExecution/outputDelta'){
    const turn=state.turns.get(p.turnId),row=turn?.querySelector(`[data-item-id="${CSS.escape(String(p.itemId))}"]`),item=state.activityItems.get(p.turnId)?.get(String(p.itemId));
    if(item)item.aggregatedOutput=(item.aggregatedOutput||'')+(p.delta||'');
    if(row&&row.classList.contains('expanded')&&!isExplorationActivity(item||{})){
      const target=row.nextElementSibling?.querySelector('.command-shell-output pre');
      if(target){target.textContent=(target.classList.contains('empty')?'':target.textContent||'')+(p.delta||'');target.classList.remove('empty')}
    }else if(row?.nextElementSibling){
      row.nextElementSibling.dataset.lazyOutput='true';
    }
  }
  else if(method==='item/commandExecution/terminalInteraction')applyTerminalInteraction(p)
  else if(method==='item/fileChange/outputDelta'){
    const itemId=String(p.itemId),key=`${p.turnId}\0${itemId}`,current=pendingFileChangeDeltas.get(key)?.item||state.activityItems.get(p.turnId)?.get(itemId);
    const item=current?.type==='fileChange'?{...current,status:'inProgress'}:{id:itemId,type:'fileChange',status:'inProgress',changes:[]};
    item.aggregatedOutput=(item.aggregatedOutput||'')+(p.delta||'');
    if(current)current.aggregatedOutput=item.aggregatedOutput;
    pendingFileChangeDeltas.set(key,{item,turnId:p.turnId});
    if(!fileChangeDeltaRaf)fileChangeDeltaRaf=requestAnimationFrame(flushFileChangeDeltas);
  }
  else if(method==='item/fileChange/patchUpdated'){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId),item=current?.type==='fileChange'?{...current,status:'inProgress',changes:p.changes||[]}:{id:itemId,type:'fileChange',status:'inProgress',changes:p.changes||[]};upsertItem(item,p.turnId)}
  else if(method==='turn/diff/updated'){if(p.threadId&&state.active?.id&&p.threadId!==state.active.id)return;recordTurnReview(p.turnId,p.diff||'','native')}
  else if(method==='turn/completed'){if((!p.threadId||p.threadId===state.active?.id)&&(!p.turn?.id||activeTurnId()===p.turn.id))setActiveTurnId('');if(p.turn?.id)recordTurnMeta({...p.turn,completedAtMs:normalizeEpochMs(p.turn.completedAtMs||p.turn.completedAt)||Date.now()});if(p.turn?.items)for(const i of p.turn.items)upsertItem(i,p.turn.id);if(p.turn?.id){syncTurnEditedFilesCard(p.turn.id);syncTurnOutcomeNotice(p.turn);syncWorkedForDivider(p.turn.id,turnDurationMs(p.turn));syncTurnMessageMeta(p.turn.id)}renderComposerTelemetry();if(state.active?.id&&(!p.threadId||p.threadId===state.active.id))void loadThreadUsage(state.active.id);scheduleTraceRender();maybeNotifyTaskCompleted(p);scheduleActiveThreadSync(0);refreshThreadsSoon()}
  else if(method==='thread/tokenUsage/updated'){const threadId=p.threadId||state.active?.id;if(threadId&&p.tokenUsage)capBoundedMap(state.tokenUsage,threadId,p.tokenUsage,200);if(threadId===state.active?.id)renderContextUsage()}
  else if(method==='thread/status/changed'){
    if(p.threadId===state.active?.id){
      const wasUnloaded=state.active.status?.type==='notLoaded';
      state.active.status=p.status;
      if(wasUnloaded)void subscribeToLoadedThread(state.active);
      scheduleActiveThreadSync(0);
    }
    refreshThreadsSoon();
  }
  else if(method==='error'){
    const errMsg=formatTurnErrorMessage(p.error||p.message)||t('Codex error');
    toast(errMsg,5200);
    if(!p.willRetry&&p.turnId&&(!p.threadId||p.threadId===state.active?.id)){
      syncTurnOutcomeNotice({id:p.turnId,status:'failed',error:p.error||{message:errMsg}});
      scrollBottom();
    }
  }
}
const pendingReasoningDeltas=new Map();
let reasoningDeltaRaf=0;
function flushReasoningDeltas(){
  reasoningDeltaRaf=0;
  for(const [,entry] of pendingReasoningDeltas){
    upsertItem(entry.item,entry.turnId);
  }
  pendingReasoningDeltas.clear();
  scrollBottom();
}
function upsertReasoningDelta(p,field){
  const itemId=String(p.itemId),key=`${p.turnId}\0${itemId}`;
  const queued=pendingReasoningDeltas.get(key)?.item;
  const current=queued||state.activityItems.get(p.turnId)?.get(itemId);
  const item=current?.type==='reasoning'?{...current,status:'inProgress'}:{id:itemId,type:'reasoning',status:'inProgress',summary:[],content:[]};
  if(field){const index=field==='summary'?(p.summaryIndex??0):(p.contentIndex??0),parts=Array.isArray(item[field])?[...item[field]]:[];while(parts.length<=index)parts.push('');parts[index]=(parts[index]||'')+(p.delta||'');item[field]=parts}
  pendingReasoningDeltas.set(key,{item,turnId:p.turnId});
  if(!reasoningDeltaRaf)reasoningDeltaRaf=requestAnimationFrame(flushReasoningDeltas);
}
function setApprovalWaiting(group,itemId,waiting){if(!group)return;const row=itemId?group.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`):null,summary=group.querySelector('.activity-summary-copy');group.classList.toggle('waiting-approval',waiting);if(waiting){summary.textContent='Waiting for approval';summary.classList.remove('loading-shimmer');if(row){row.querySelector('.activity-name')?.classList.remove('loading-shimmer');state.motion.get(row)?.pause()}}else{if(row){row.querySelector('.activity-name')?.classList.add('loading-shimmer');const clip=state.motion.get(row),holder=row.querySelector('.activity-motion');if(clip)clip.play();else if(holder&&!reducedMotion.matches)mountMotion(row,holder.dataset.animation)}updateActivitySummary(group)}}
function approvalIcon(kind){return kind==='network'?fastIcon('globe'):kind==='patch'?fastIcon('fileDiff'):kind==='permission'?fastIcon('shield'):fastIcon('terminal')}
function approvalBody(model,p){if(model.kind==='exec'||model.kind==='network')return `<div class="approval-command"><code>${escapeHtml(p.command||model.title)}</code></div>`;if(model.kind==='patch'){const review=diffForTurn(p.turnId);return review?.hasChanges?`<button type="button" class="approval-review-link">${fastIcon('fileDiff')}<span>Review ${review.fileCount} changed file${review.fileCount===1?'':'s'}</span><span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span></button>`:''}return permissionRows(p.permissions).map(row=>`<div class="permission-row"><span>${escapeHtml(t(row.label==='Read'?'Read access':row.label))}</span><code>${escapeHtml(shortPath(row.value))}</code></div>`).join('')}
function finishRequestCard(reqId,group,itemId){
  setApprovalWaiting(group,itemId,false);
  if(group?.dataset.syntheticRequestGroup==='true'&&!group.querySelector('.activity-item'))group.remove();
  state.requestCards.delete(reqId);
}
function renderUserInputRequestCard(req){
  const p=req.params||{};
  const questions=Array.isArray(p.questions)?p.questions:[];
  const syntheticId=p.itemId||`user-input-${++requestControlSeq}`;
  const group=ensureActivity(p.turnId||'user-input',$('#conversation'),syntheticId);
  if(!group.querySelector('.activity-item'))group.dataset.syntheticRequestGroup='true';
  const card=document.createElement('section');
  card.className='approval-card request-input-card';
  card.dataset.codexApprovalSurface='';
  const content=document.createElement('div');
  content.className='approval-content';
  const identity=document.createElement('div');
  identity.className='approval-identity';
  identity.innerHTML=`${fastIcon('circleHelp')}<span data-i18n-ui>${escapeHtml(t('Input required'))}</span>`;
  content.append(identity);
  const form=document.createElement('form');
  form.className='approval-body';
  const collectors=[];
  for(const q of questions){
    const block=document.createElement('div');
    block.className='request-question-block';
    if(q.header){
      const hdr=document.createElement('div');hdr.className='request-question-header';hdr.setAttribute('data-i18n-ignore','');hdr.textContent=q.header;block.append(hdr);
    }
    const qt=document.createElement('div');qt.className='request-question-text';qt.setAttribute('data-i18n-ignore','');qt.textContent=q.question||'';block.append(qt);
    const options=Array.isArray(q.options)?q.options:[];
    const groupSeq=++requestControlSeq;
    const name=`q_req_${groupSeq}`;
    let otherInput=null;
    if(options.length){
      const list=document.createElement('div');list.className='request-options';
      options.forEach((opt,idx)=>{
        const lbl=document.createElement('label');lbl.className='request-option';
        const radio=document.createElement('input');radio.type='radio';radio.name=name;radio.value=opt.label;if(idx===0)radio.checked=true;
        const copy=document.createElement('span');copy.className='request-option-copy';copy.setAttribute('data-i18n-ignore','');
        const st=document.createElement('strong');st.textContent=opt.label;
        copy.append(st);
        if(opt.description){const sm=document.createElement('small');sm.textContent=opt.description;copy.append(sm)}
        lbl.append(radio,copy);list.append(lbl);
      });
      if(q.isOther){
        const lbl=document.createElement('label');lbl.className='request-option';
        const radio=document.createElement('input');radio.type='radio';radio.name=name;radio.dataset.isOther='true';radio.value='';
        const copy=document.createElement('span');copy.className='request-option-copy';
        const st=document.createElement('strong');st.setAttribute('data-i18n-ui','');st.textContent=t('Other');
        copy.append(st);lbl.append(radio,copy);list.append(lbl);
        otherInput=document.createElement('input');
        otherInput.type=q.isSecret?'password':'text';
        otherInput.className='request-field-input';
        otherInput.setAttribute('aria-label',t('Other'));
        otherInput.placeholder=t('Enter your answer…');
        otherInput.hidden=true;
        list.addEventListener('change',()=>{
          const checked=list.querySelector(`input[name="${CSS.escape(name)}"]:checked`);
          otherInput.hidden=checked?.dataset.isOther!=='true';
          if(!otherInput.hidden)otherInput.focus();
        });
        block.append(list,otherInput);
      }else{
        block.append(list);
      }
      collectors.push(()=>{
        const checked=block.querySelector(`input[name="${CSS.escape(name)}"]:checked`);
        if(checked?.dataset.isOther==='true'){const v=otherInput?.value.trim()||'';return[q.id,{answers:v?[v]:[]}]}
        const sel=checked?.value||'';
        return[q.id,{answers:sel?[sel]:[]}];
      });
    }else{
      const inp=document.createElement('input');
      inp.type=q.isSecret?'password':'text';
      inp.className='request-field-input';
      inp.setAttribute('aria-label',q.question||q.header||t('Input required'));
      inp.placeholder=t('Enter your answer…');
      block.append(inp);
      collectors.push(()=>{const v=inp.value.trim();return[q.id,{answers:v?[v]:[]}]});
    }
    form.append(block);
  }
  const actions=document.createElement('div');
  actions.className='approval-actions';
  const mainActions=document.createElement('div');
  mainActions.className='approval-actions-main';
  const cancelBtn=document.createElement('button');cancelBtn.type='button';cancelBtn.className='approval-deny';cancelBtn.setAttribute('data-i18n-ui','');cancelBtn.textContent=t('Cancel');
  const submitBtn=document.createElement('button');submitBtn.type='submit';submitBtn.className='approval-primary';submitBtn.setAttribute('data-i18n-ui','');submitBtn.textContent=t('Submit');
  mainActions.append(cancelBtn,submitBtn);
  actions.append(mainActions);
  form.append(actions);
  card.append(content,form);
  group.after(card);
  const trackItemId=p.itemId||null;
  state.requestCards.set(req.id,{card,group,itemId:trackItemId,threadId:p.threadId||state.active?.id||null});
  setApprovalWaiting(group,trackItemId,true);
  const send=(payload)=>{
    const buttons=[...card.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
    respondToCodex(req.id,payload).then(()=>{
      card.remove();
      finishRequestCard(req.id,group,trackItemId);
    }).catch(error=>{
      if(!state.requestCards.has(req.id))return;
      buttons.forEach(b=>b.disabled=false);
      setApprovalWaiting(group,trackItemId,true);
      if(!error?.silentTransportSwitch)toast(error.message);
    });
  };
  form.onsubmit=e=>{e.preventDefault();const answers={};for(const fn of collectors){const [qid,val]=fn();answers[qid]=val}send({answers})};
  cancelBtn.onclick=()=>send({answers:{}});
  scrollBottom();
}
function renderMcpElicitationCard(req){
  const p=req.params||{};
  const group=ensureActivity(p.turnId||'elicitation',$('#conversation'),`elicitation-${++requestControlSeq}`);
  if(!group.querySelector('.activity-item'))group.dataset.syntheticRequestGroup='true';
  const card=document.createElement('section');
  card.className='approval-card request-input-card';
  card.dataset.codexApprovalSurface='';
  const content=document.createElement('div');content.className='approval-content';
  const identity=document.createElement('div');identity.className='approval-identity';
  const srvName=document.createElement('span');srvName.setAttribute('data-i18n-ignore','');srvName.textContent=p.serverName||'MCP';
  identity.innerHTML=fastIcon('wrench');
  identity.append(srvName);
  const title=document.createElement('div');title.className='approval-title';
  if(p.message){title.setAttribute('data-i18n-ignore','');title.textContent=p.message}
  else{title.setAttribute('data-i18n-ui','');title.textContent=t('Input required')}
  content.append(identity,title);
  const form=document.createElement('form');form.className='approval-body';
  const collectors=[];
  const validators=[];
  let safeUrlHref='';
  if(p.mode==='url'){
    if(p.url){
      try{const u=new URL(p.url);if(u.protocol==='http:'||u.protocol==='https:')safeUrlHref=u.href}catch{}
    }
    if(safeUrlHref){
      const a=document.createElement('a');a.className='request-url-link';a.href=safeUrlHref;a.target='_blank';a.rel='noopener noreferrer';a.setAttribute('data-i18n-ui','');a.textContent=t('Open link');
      content.append(a);
    }else{
      const warn=document.createElement('div');warn.className='request-question-text';warn.setAttribute('data-i18n-ui','');warn.textContent=t('Invalid or unsafe URL');
      content.append(warn);
    }
  }else if(p.requestedSchema?.properties&&typeof p.requestedSchema.properties==='object'){
    const required=new Set(Array.isArray(p.requestedSchema.required)?p.requestedSchema.required:[]);
    for(const [key,schema] of Object.entries(p.requestedSchema.properties)){
      if(!schema||typeof schema!=='object')continue;
      const fieldId=`elicit-field-${++requestControlSeq}`;
      const block=document.createElement('div');block.className='request-question-block';
      const lbl=document.createElement('label');lbl.className='request-question-header';lbl.setAttribute('data-i18n-ignore','');lbl.htmlFor=fieldId;
      lbl.textContent=(schema.title||key)+(required.has(key)?' *':'');
      block.append(lbl);
      if(schema.description){const desc=document.createElement('small');desc.setAttribute('data-i18n-ignore','');desc.textContent=schema.description;block.append(desc)}
      if(schema.type==='boolean'){
        const wrap=document.createElement('label');wrap.className='request-option';
        const cb=document.createElement('input');cb.id=fieldId;cb.type='checkbox';cb.checked=Boolean(schema.default);
        const span=document.createElement('span');span.setAttribute('data-i18n-ignore','');span.textContent=schema.title||key;
        wrap.append(cb,span);block.append(wrap);
        collectors.push(()=>[key,cb.checked]);
      }else if(schema.type==='array'&&schema.items){
        const opts=Array.isArray(schema.items.anyOf)?schema.items.anyOf.map(o=>({value:o.const,label:o.title??String(o.const)})):(Array.isArray(schema.items.enum)?schema.items.enum.map(v=>({value:v,label:String(v)})):[]);
        const defaults=new Set(Array.isArray(schema.default)?schema.default:[]);
        const boxes=[];
        const list=document.createElement('div');list.className='request-options';
        opts.forEach((opt,idx)=>{
          const wrap=document.createElement('label');wrap.className='request-option';
          const cb=document.createElement('input');cb.type='checkbox';if(idx===0)cb.id=fieldId;cb.checked=defaults.has(opt.value);
          const span=document.createElement('span');span.setAttribute('data-i18n-ignore','');span.textContent=opt.label;
          wrap.append(cb,span);list.append(wrap);boxes.push({cb,rawValue:opt.value});
        });
        block.append(list);
        if(required.has(key))validators.push(()=>{if(!boxes.some(b=>b.cb.checked)){toast(`${schema.title||key}: ${t('Input required')}`);return false}return true});
        collectors.push(()=>[key,boxes.filter(b=>b.cb.checked).map(b=>b.rawValue)]);
      }else if(Array.isArray(schema.oneOf)||Array.isArray(schema.enum)){
        const opts=Array.isArray(schema.oneOf)?schema.oneOf.map(o=>({value:o.const,label:o.title??String(o.const)})):schema.enum.map((v,i)=>({value:v,label:String(schema.enumNames?.[i]??v)}));
        const sel=document.createElement('select');sel.id=fieldId;sel.className='request-field-select';sel.required=required.has(key);
        const rawMap=[];
        if(!required.has(key)){
          const blank=document.createElement('option');blank.value='';blank.setAttribute('data-i18n-ui','');blank.textContent=t('Select an option');sel.append(blank);
          rawMap.push(undefined);
        }
        opts.forEach(opt=>{
          const o=document.createElement('option');o.value=String(rawMap.length);o.setAttribute('data-i18n-ignore','');o.textContent=opt.label;
          if(schema.default===opt.value)o.selected=true;
          rawMap.push(opt.value);sel.append(o);
        });
        block.append(sel);
        collectors.push(()=>[key,sel.value===''?undefined:rawMap[Number(sel.value)]]);
      }else if(schema.type==='number'||schema.type==='integer'){
        const inp=document.createElement('input');inp.id=fieldId;inp.type='number';inp.className='request-field-input';inp.required=required.has(key);
        if(schema.minimum!=null)inp.min=String(schema.minimum);
        if(schema.maximum!=null)inp.max=String(schema.maximum);
        inp.step=schema.type==='integer'?'1':'any';
        if(schema.default!=null)inp.value=String(schema.default);
        block.append(inp);
        collectors.push(()=>[key,inp.value===''?undefined:Number(inp.value)]);
      }else{
        const inp=document.createElement('input');inp.id=fieldId;inp.className='request-field-input';inp.required=required.has(key);
        inp.type=schema.format==='email'?'email':schema.format==='uri'?'url':schema.format==='date'?'date':'text';
        if(schema.format==='date-time')inp.placeholder='YYYY-MM-DDTHH:mm:ssZ';
        if(schema.minLength!=null)inp.minLength=Number(schema.minLength);
        if(schema.maxLength!=null)inp.maxLength=Number(schema.maxLength);
        if(schema.default!=null)inp.value=String(schema.default);
        block.append(inp);
        collectors.push(()=>[key,(inp.value===''&&!required.has(key))?undefined:inp.value]);
      }
      form.append(block);
    }
  }
  const actions=document.createElement('div');actions.className='approval-actions';
  const mainActions=document.createElement('div');mainActions.className='approval-actions-main';
  const declineBtn=document.createElement('button');declineBtn.type='button';declineBtn.className='approval-deny';declineBtn.setAttribute('data-i18n-ui','');declineBtn.textContent=t('Decline');
  const cancelBtn=document.createElement('button');cancelBtn.type='button';cancelBtn.setAttribute('data-i18n-ui','');cancelBtn.textContent=t('Cancel');
  const submitBtn=document.createElement('button');submitBtn.type='submit';submitBtn.className='approval-primary';submitBtn.setAttribute('data-i18n-ui','');submitBtn.textContent=t(p.mode==='url'?'Confirm':'Submit');
  if(p.mode==='url'&&!safeUrlHref)submitBtn.disabled=true;
  mainActions.append(declineBtn,cancelBtn,submitBtn);
  actions.append(mainActions);
  form.append(actions);
  card.append(content,form);
  group.after(card);
  state.requestCards.set(req.id,{card,group,itemId:null,threadId:p.threadId||state.active?.id||null});
  setApprovalWaiting(group,null,true);
  const send=(payload)=>{
    const buttons=[...card.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
    respondToCodex(req.id,payload).then(()=>{
      card.remove();
      finishRequestCard(req.id,group,null);
    }).catch(error=>{
      if(!state.requestCards.has(req.id))return;
      buttons.forEach(b=>{b.disabled=(b===submitBtn&&p.mode==='url'&&!safeUrlHref)});
      setApprovalWaiting(group,null,true);
      if(!error?.silentTransportSwitch)toast(error.message);
    });
  };
  form.onsubmit=e=>{
    e.preventDefault();
    if(p.mode==='url'){if(!safeUrlHref)return;send({action:'accept',content:null});return}
    for(const check of validators)if(!check())return;
    const contentObj={};
    for(const fn of collectors){const [k,v]=fn();if(v!==undefined)contentObj[k]=v}
    send({action:'accept',content:contentObj});
  };
  declineBtn.onclick=()=>send({action:'decline',content:null});
  cancelBtn.onclick=()=>send({action:'cancel',content:null});
  scrollBottom();
}
async function onServerRequest(req){
  const p=req.params||{};
  if(p.threadId && p.threadId!==state.active?.id){
    pendingThreadApprovals.add(p.threadId);
    syncThreadWorkingRows(p.threadId,state.threads.find(x=>x.id===p.threadId)?.status);
    toast(t('Approval required'));
    return;
  }
  if(state.requestCards.get(req.id)?.card.isConnected)return;
  if(req.method==='item/tool/requestUserInput'){resumeFollowingBeforeUpdate();renderUserInputRequestCard(req);return}
  if(req.method==='mcpServer/elicitation/request'){resumeFollowingBeforeUpdate();renderMcpElicitationCard(req);return}
  if(!['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval'].includes(req.method))return;
  resumeFollowingBeforeUpdate();
  const group=ensureActivity(p.turnId||'approval',$('#conversation'),p.itemId),model=buildApprovalModel(req),card=document.createElement('section');card.className='approval-card';card.dataset.codexApprovalSurface='';card.innerHTML=`<div class="approval-content"><div class="approval-identity">${approvalIcon(model.kind)}<span>${escapeHtml(model.identity)}</span></div><div class="approval-title">${escapeHtml(model.title)}</div>${model.subtitle?`<div class="approval-subtitle">${escapeHtml(shortPath(model.subtitle))}</div>`:''}${model.reason?`<div class="approval-reason"><span>Reason</span><p>${escapeHtml(model.reason)}</p></div>`:''}</div><div class="approval-body">${approvalBody(model,p)}</div><form class="approval-actions">${model.leading?`<button type="button" class="approval-leading">${escapeHtml(model.leading.label)}</button>`:''}<div class="approval-actions-main"><button type="button" class="approval-deny">${escapeHtml(model.deny.label)}</button>${model.scoped?`<div class="approval-split"><button type="submit" class="approval-primary">${escapeHtml(model.primary.label)}</button><button type="button" class="approval-menu-toggle" aria-label="Approval options" aria-expanded="false">${fastIcon('chevronDown')}</button><div class="approval-menu" hidden><button type="button" class="approval-scoped">${escapeHtml(model.scoped.label)}</button></div></div>`:`<button type="submit" class="approval-primary">${escapeHtml(model.primary.label)}</button>`}</div></form>`;group.after(card);state.requestCards.set(req.id,{card,group,itemId:p.itemId,threadId:p.threadId||state.active?.id||null});setApprovalWaiting(group,p.itemId,true);const answer=(decision)=>{const buttons=[...card.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);respondToCodex(req.id,model.kind==='permission'?decision:{decision}).then(()=>{setApprovalWaiting(group,p.itemId,false);card.remove();state.requestCards.delete(req.id)}).catch(error=>{buttons.forEach(b=>b.disabled=false);setApprovalWaiting(group,p.itemId,true);if(!error?.silentTransportSwitch)toast(error.message)})};card.querySelector('form').onsubmit=e=>{e.preventDefault();answer(model.primary.decision)};card.querySelector('.approval-deny').onclick=()=>answer(model.deny.decision);card.querySelector('.approval-scoped')?.addEventListener('click',()=>answer(model.scoped.decision));card.querySelector('.approval-leading')?.addEventListener('click',()=>answer(model.leading.decision));card.querySelector('.approval-review-link')?.addEventListener('click',()=>openReviewPanel(diffForTurn(p.turnId)));const menuToggle=card.querySelector('.approval-menu-toggle'),menu=card.querySelector('.approval-menu');menuToggle?.addEventListener('click',event=>{event.stopPropagation();const open=menu.hidden;menu.hidden=!open;menuToggle.setAttribute('aria-expanded',String(open))});scrollBottom()}
const slashCommandCatalog=[
  {id:'model',title:'Model',description:'Choose model',icon:'wrench'},
  {id:'plan',title:'Plan mode',description:'Turn plan mode on',icon:'list',dynamicDescription:()=>state.planMode?'Turn plan mode off':'Turn plan mode on'},
  {id:'permissions',title:'Permissions',description:'Change approval and sandbox mode',icon:'shield'},
  {id:'project',title:'Project',description:'Choose project for new tasks',icon:'folderOpen'},
  {id:'reasoning',title:'Reasoning',description:'Choose reasoning effort',icon:'wrench'},
  {id:'new',title:'New chat',description:'Start a new conversation',icon:'plus'},
  {id:'mention',title:'Mention',description:'Reference files, skills, plugins, or tasks',icon:'messageSquare'},
  {id:'attach',title:'Attach file',description:'Upload files or images',icon:'paperclip'},
  {id:'skills',title:'Skills',description:'Browse and insert available skills',icon:'command'},
  {id:'plugins',title:'Plugins',description:'Browse installed plugins and apps',icon:'globe'},
  {id:'init',title:'Init',description:'Create an AGENTS.md file with instructions for Codex',icon:'file'},
  {id:'mcp',title:'MCP',description:'Show MCP server status',icon:'wrench'},
  {id:'diff',title:'Diff',description:'Open the review diff panel',icon:'fileDiff',requiresThread:true},
  {id:'review',title:'Code review',description:'Review uncommitted changes in this task',icon:'eye',requiresThread:true},
  {id:'compact',title:'Compact',description:"Compact this task's context",icon:'list',requiresThread:true},
  {id:'fork',title:'Fork',description:'Fork this task into a new chat',icon:'gitBranch',requiresThread:true},
  {id:'rename',title:'Rename',description:'Rename this chat',icon:'pencil',requiresThread:true},
  {id:'archive',title:'Archive',description:'Archive this chat',icon:'archive',requiresThread:true},
  {id:'goal',title:'Goal',description:'View or set the goal for this task',icon:'info',requiresThread:true},
  {id:'status',title:'Status',description:'Show task id, context usage, and rate limits',icon:'info'},
  {id:'help',title:'Help',description:'Show keyboard shortcuts',icon:'circleHelp'},
];
function refreshOpenAutocompleteIfType(types){
  const type=autocompleteState.match?.type;
  if(type&&types.includes(type)&&$('#composerAutocomplete')?.hidden===false){
    searchMentionSuggestions(autocompleteState.match,{skipRemoteFiles:type==='mention'});
  }
}
async function ensureSkillsCatalog({force=false}={}){
  const cwd=currentComposerCwd(),cwdKey=normalizePathKey(cwd);
  if(!state.connected)return skillsCatalog.cwd===cwdKey?skillsCatalog.items:[];
  const fresh=!force&&skillsCatalog.cwd===cwdKey&&skillsCatalog.fetchedAt>0&&Date.now()-skillsCatalog.fetchedAt<CATALOG_CACHE_TTL_MS;
  if(fresh)return skillsCatalog.items;
  if(skillsCatalog.promise&&skillsCatalog.cwd===cwdKey&&!force)return skillsCatalog.promise;
  if(skillsCatalog.cwd!==cwdKey){skillsCatalog.items=[];skillsCatalog.fetchedAt=0;skillsCatalog.error=''}
  const requestCwd=cwd,requestKey=cwdKey,gate=skillsCatalogGate.next();
  skillsCatalog.cwd=requestKey;
  skillsCatalog.error='';
  const task=(async()=>{
    try{
      const res=await rpc('skills/list',{...(requestCwd?{cwds:[requestCwd]}:{}),...(force?{forceReload:true}:{})});
      if(!skillsCatalogGate.isCurrent(gate)||skillsCatalog.cwd!==requestKey)return skillsCatalog.cwd===requestKey?skillsCatalog.items:[];
      const entry=Array.isArray(res?.data)?res.data[0]:null;
      const seenPaths=new Set();
      const nameCounts=new Map();
      const rawItems=[];
      for(const s of Array.isArray(entry?.skills)?entry.skills:[]){
        if(!s?.name||!s?.path)continue;
        const pKey=`${s.name}\0${s.path.toLowerCase()}`;
        if(seenPaths.has(pKey))continue;
        seenPaths.add(pKey);
        nameCounts.set(s.name,(nameCounts.get(s.name)||0)+1);
        rawItems.push(s);
      }
      const items=rawItems.map(s=>({
        ...s,
        uid:nameCounts.get(s.name)>1?`skill:${s.name}#${s.pluginId||s.scope}:${shortHash(s.path)}`:`skill:${s.name}`,
      }));
      skillsCatalog.items=items;
      skillsCatalog.fetchedAt=Date.now();
      skillsCatalog.error='';
      refreshOpenAutocompleteIfType(['skill','mention']);
      return items;
    }catch(error){
      if(skillsCatalogGate.isCurrent(gate)&&skillsCatalog.cwd===requestKey){
        skillsCatalog.error=error?.message||'Could not load skills';
      }
      return skillsCatalog.cwd===requestKey?skillsCatalog.items:[];
    }finally{
      if(skillsCatalog.promise===task)skillsCatalog.promise=null;
    }
  })();
  skillsCatalog.promise=task;
  return task;
}
function shortHash(value=''){let h=0;const s=String(value);for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))>>>0;return h.toString(36)}
async function ensurePluginsCatalog({force=false}={}){
  const cwd=currentComposerCwd(),cwdKey=normalizePathKey(cwd),threadId=state.active?.id||'';
  if(!state.connected)return pluginsCatalog.cwd===cwdKey?pluginsCatalog:{cwd:cwdKey,items:[],apps:[],error:''};
  const fresh=!force&&pluginsCatalog.cwd===cwdKey&&pluginsCatalog.appsThreadId===threadId&&pluginsCatalog.fetchedAt>0&&Date.now()-pluginsCatalog.fetchedAt<CATALOG_CACHE_TTL_MS;
  if(fresh)return pluginsCatalog;
  if(pluginsCatalog.promise&&pluginsCatalog.cwd===cwdKey&&pluginsCatalog.appsThreadId===threadId&&!force)return pluginsCatalog.promise;
  if(pluginsCatalog.cwd!==cwdKey){pluginsCatalog.items=[];pluginsCatalog.apps=[];pluginsCatalog.fetchedAt=0;pluginsCatalog.error=''}
  const requestCwd=cwd,requestKey=cwdKey,gate=pluginsCatalogGate.next();
  pluginsCatalog.cwd=requestKey;
  pluginsCatalog.appsThreadId=threadId;
  pluginsCatalog.error='';
  const task=(async()=>{
    let pluginErr=null,appErr=null;
    try{
      const [pluginRes,appRes]=await Promise.all([
        rpc('plugin/installed',requestCwd?{cwds:[requestCwd]}:{}).catch(err=>{pluginErr=err;return null}),
        rpc('app/installed',threadId?{threadId}:{}).catch(err=>{appErr=err;return null}),
      ]);
      if(!pluginsCatalogGate.isCurrent(gate)||pluginsCatalog.cwd!==requestKey)return pluginsCatalog;
      if(pluginErr&&appErr)throw pluginErr;
      if(!pluginErr){
        const items=[];
        const seen=new Set();
        for(const market of Array.isArray(pluginRes?.marketplaces)?pluginRes.marketplaces:[]){
          for(const p of Array.isArray(market?.plugins)?market.plugins:[]){
            if(!p?.id||!p.installed||seen.has(p.id))continue;
            seen.add(p.id);
            items.push({...p,marketplace:market.displayName||market.name||''});
          }
        }
        pluginsCatalog.items=items;
      }
      if(!appErr){
        pluginsCatalog.apps=Array.isArray(appRes?.apps)?appRes.apps.filter(a=>a?.id):[];
      }
      if(!pluginErr&&!appErr)pluginsCatalog.fetchedAt=Date.now();
      else pluginsCatalog.error=(pluginErr||appErr)?.message||'Could not load plugins';
      refreshOpenAutocompleteIfType(['mention']);
      return pluginsCatalog;
    }catch(error){
      if(pluginsCatalogGate.isCurrent(gate)&&pluginsCatalog.cwd===requestKey){
        pluginsCatalog.error=error?.message||'Could not load plugins';
      }
      return pluginsCatalog;
    }finally{
      if(pluginsCatalog.promise===task)pluginsCatalog.promise=null;
    }
  })();
  pluginsCatalog.promise=task;
  return task;
}
function closeComposerAutocomplete(){clearTimeout(mentionSearchTimer);mentionSearchController?.abort();mentionSearchController=null;const menu=$('#composerAutocomplete');autocompleteState.requestId++;menu.hidden=true;menu.replaceChildren();delete menu.dataset.type;autocompleteState.match=null;autocompleteState.items=[];autocompleteState.selected=0;autocompleteState.selectedId='';autocompleteState.message=''}
function renderComposerAutocomplete(){
  const menu=$('#composerAutocomplete'),items=autocompleteState.items,matchType=autocompleteState.match?.type||'';
  menu.innerHTML='';
  menu.dataset.type=matchType;
  const ariaLabel=matchType==='slash'?'Slash command menu':(matchType==='skill'?'Skills menu':'Mention menu');
  menu.setAttribute('aria-label',t(ariaLabel));
  if(items.length){
    if(autocompleteState.selectedId){
      const matchIndex=items.findIndex(it=>it.id===autocompleteState.selectedId);
      if(matchIndex>=0)autocompleteState.selected=matchIndex;
    }
    autocompleteState.selected=Math.max(0,Math.min(autocompleteState.selected,items.length-1));
    autocompleteState.selectedId=items[autocompleteState.selected]?.id||'';
  }else{
    autocompleteState.selected=0;
    autocompleteState.selectedId='';
  }
  if(matchType==='mention'&&!(autocompleteState.match?.query||'').trim()&&items.length){
    const hint=document.createElement('div');
    hint.className='autocomplete-hint';
    hint.textContent=t('Type to search for files');
    menu.append(hint);
  }
  if(!items.length){
    const empty=document.createElement('div');
    empty.className='autocomplete-empty';
    empty.textContent=t(autocompleteState.message||(matchType==='mention'?'Type to search for files':(matchType==='skill'?'No matching skills':'No commands')));
    menu.append(empty);
  }else{
    let lastGroup='';
    for(const[index,item]of items.entries()){
      if(item.group&&item.group!==lastGroup){
        lastGroup=item.group;
        const head=document.createElement('div');
        head.className='autocomplete-group-label';
        head.textContent=t(item.group);
        menu.append(head);
      }
      const button=document.createElement('button');
      button.type='button';
      button.className='autocomplete-item'+(index===autocompleteState.selected?' selected':'');
      button.dataset.autocompleteId=item.id;
      button.role='option';
      button.setAttribute('aria-selected',String(index===autocompleteState.selected));
      const label=item.source?item.title:t(item.title);
      const rawDesc=typeof item.dynamicDescription==='function'?item.dynamicDescription():item.description;
      const isStaticDesc=!item.source||item.source==='action'||(item.source==='app'&&(rawDesc==='App'||rawDesc==='Connected app'))||((item.source==='file'||item.source==='folder')&&(rawDesc==='File'||rawDesc==='Folder'));
      const desc=item.source==='task'?`${t('Task')} · ${item.pathLabel||rawDesc}`:(item.source==='agent'?`${t('Agent')} · ${rawDesc}`:(isStaticDesc?t(rawDesc||''):String(rawDesc||'')));
      const badge=item.badge?`<span class="autocomplete-badge">${escapeHtml(t(item.badge))}</span>`:'';
      button.innerHTML=`${fastIcon(item.icon||'file')}<span class="autocomplete-copy"><span class="autocomplete-head"><strong class="autocomplete-title">${escapeHtml(label)}</strong>${badge}</span><small class="autocomplete-description" data-i18n-ignore>${escapeHtml(desc)}</small></span>`;
      button.onpointerdown=event=>event.preventDefault();
      button.onclick=()=>selectComposerAutocomplete(index);
      menu.append(button);
    }
  }
  menu.hidden=false;
  menu.querySelector('.autocomplete-item.selected')?.scrollIntoView({block:'nearest'});
}
function currentComposerCwd(){if(state.projectless&&!state.active)return'';const path=state.active?.cwd||$('#projectPath').textContent||state.config.defaultCwd;return resolveHomePrefix(path)}
function skillScopeLabel(scope,pluginId){if(pluginId)return'Plugin';if(scope==='system')return'System';if(scope==='repo')return'Repo';return'User'}
function buildSkillSuggestions(needle,limit=30){
  const cwdKey=normalizePathKey(currentComposerCwd());
  if(skillsCatalog.cwd!==cwdKey)return[];
  return skillsCatalog.items
    .filter(s=>s.enabled!==false)
    .filter(s=>{
      if(!needle)return true;
      return `${s.name} ${s.displayName||''} ${s.description||''} ${s.pluginId||''}`.toLowerCase().includes(needle);
    })
    .sort((a,b)=>{
      const aName=(a.displayName||a.name).toLowerCase(),bName=(b.displayName||b.name).toLowerCase();
      const score=s=>{
        const n=s.name.toLowerCase(),d=(s.displayName||'').toLowerCase();
        if(!needle)return s.pluginId?1:(s.scope==='system'?2:0);
        if(n===needle||d===needle)return 0;
        if(n.startsWith(needle)||d.startsWith(needle))return 1;
        return 2;
      };
      return score(a)-score(b)||aName.localeCompare(bName);
    })
    .slice(0,limit)
    .map(s=>({
      id:s.uid||`skill:${s.name}`,
      source:'skill',
      group:'Skills',
      name:s.name,
      path:s.path,
      title:s.displayName||s.name,
      description:s.description||s.name,
      badge:skillScopeLabel(s.scope,s.pluginId),
      icon:'command',
    }));
}
function buildLocalMentionGroups(needle,isEmpty){
  const cwdKey=normalizePathKey(currentComposerCwd());
  const agents=[...state.sideTasks.values()]
    .filter(task=>{
      if(!needle)return true;
      return `${task.agentPath||''} ${task.model||''} ${task.prompt||''} ${task.threadId||''}`.toLowerCase().includes(needle);
    })
    .slice(0,isEmpty?3:5)
    .map(task=>{
      const label=(task.agentPath||task.model||task.threadId||'Agent').replace(/\s+/g,' ').trim();
      return {
        id:`agent:${task.threadId}`,
        source:'agent',
        group:'Agents',
        threadId:task.threadId,
        title:label,
        description:(task.message||task.prompt||task.status||'running').replace(/\s+/g,' ').trim().slice(0,120),
        badge:task.status==='completed'?'Done':'Running',
        icon:'userRound',
      };
    });
  const tasks=isEmpty?[]:state.threads
    .filter(thread=>titleOf(thread).toLowerCase().includes(needle))
    .slice(0,5)
    .map(thread=>({
      id:`task:${thread.id}`,
      source:'task',
      group:'Tasks',
      threadId:thread.id,
      title:titleOf(thread),
      pathLabel:shortPath(thread.cwd),
      description:`Task · ${shortPath(thread.cwd)}`,
      icon:'messageSquare',
    }));
  const skills=buildSkillSuggestions(needle,isEmpty?4:6);
  const plugins=[];
  if(pluginsCatalog.cwd===cwdKey){
    for(const p of pluginsCatalog.items){
      if(!p.enabled)continue;
      if(needle&&!`${p.name} ${p.displayName||''} ${p.shortDescription||''} ${p.id}`.toLowerCase().includes(needle))continue;
      plugins.push({
        id:`plugin:${p.id}`,
        source:'plugin',
        group:'Plugins',
        pluginId:p.id,
        name:p.displayName||p.name,
        title:p.displayName||p.name,
        description:p.shortDescription||p.marketplace||p.id,
        badge:'Plugin',
        icon:'globe',
      });
      if(plugins.length>=(isEmpty?3:4))break;
    }
  }
  const apps=[];
  if(pluginsCatalog.cwd===cwdKey){
    for(const a of pluginsCatalog.apps){
      if(!a.enabled)continue;
      if(needle&&!`${a.name} ${a.id}`.toLowerCase().includes(needle))continue;
      apps.push({
        id:`app:${a.id}`,
        source:'app',
        group:'Plugins',
        appId:a.id,
        name:a.name,
        title:a.name,
        description:a.callable?'Connected app':'App',
        badge:'App',
        icon:'globe',
      });
      if(plugins.length+apps.length>=(isEmpty?4:6))break;
    }
  }
  return {agents,tasks,skills,plugins:[...plugins,...apps]};
}
function changedFileSuggestions(isEmpty,needle){
  const items=[];
  for(const rawPath of state.changes.keys()){
    const clean=String(rawPath||'').replace(/\\/g,'/').trim();
    if(!clean||clean==='Changed file')continue;
    if(needle&&!clean.toLowerCase().includes(needle))continue;
    const parts=clean.split('/');
    items.push({
      id:`file:${clean}`,
      source:'file',
      group:'Changed files',
      path:clean,
      title:parts.at(-1),
      description:parts.length>1?parts.slice(0,-1).join('/'):'File',
      icon:'fileDiff',
    });
    if(items.length>=(isEmpty?4:5))break;
  }
  return items;
}
function searchMentionSuggestions(match,{skipRemoteFiles=false}={}){
  if(!skipRemoteFiles){
    clearTimeout(mentionSearchTimer);
    mentionSearchController?.abort();
    mentionSearchController=null;
  }
  const query=match.query.trim(),needle=query.toLowerCase();
  if(match.type==='skill'){
    void ensureSkillsCatalog();
    const skills=buildSkillSuggestions(needle,40);
    if(!skills.length&&!skillsCatalog.promise&&/^[A-Z][A-Z0-9_]+$/.test(query)){closeComposerAutocomplete();return}
    autocompleteState.items=skills;
    autocompleteState.selected=0;
    autocompleteState.selectedId='';
    autocompleteState.message=skills.length?'':(skillsCatalog.promise?'Loading skills…':'No matching skills');
    renderComposerAutocomplete();
    return;
  }
  const isEmpty=!query;
  void ensureSkillsCatalog();
  void ensurePluginsCatalog();
  const {agents,tasks,skills,plugins}=buildLocalMentionGroups(needle,isEmpty);
  const changed=changedFileSuggestions(isEmpty,needle);
  const cwd=currentComposerCwd();
  const combineLocal=(files=[])=>{
    const seenFiles=new Set();
    const uniqueFiles=[];
    for(const item of [...changed,...files]){
      const key=item.path.toLowerCase();
      if(seenFiles.has(key))continue;
      seenFiles.add(key);
      uniqueFiles.push(item);
    }
    return [...uniqueFiles,...agents,...skills,...plugins,...tasks];
  };
  if(!cwd){
    const action=isEmpty?[{id:'choose-project',source:'action',group:'Files',title:'Choose project',description:'Select a project to mention files',icon:'folderOpen'}]:[{id:'choose-project',source:'action',group:'Files',title:'Choose project',description:'Select a project to mention files',icon:'folderOpen'}];
    autocompleteState.items=[...action,...agents,...skills,...plugins,...tasks];
    autocompleteState.selected=0;
    autocompleteState.message=state.projectless&&!state.active?'Choose a project to mention files':'Type to search for files';
    renderComposerAutocomplete();
    return;
  }
  if(skipRemoteFiles){
    const prevFiles=autocompleteState.items.filter(it=>(it.source==='file'||it.source==='folder')&&it.group!=='Changed files');
    autocompleteState.items=combineLocal(prevFiles);
    autocompleteState.selected=Math.min(autocompleteState.selected,Math.max(0,autocompleteState.items.length-1));
    autocompleteState.message=autocompleteState.items.length?'':(isEmpty?'Type to search for files':'No files, skills, or tasks found');
    renderComposerAutocomplete();
    return;
  }
  const requestId=++autocompleteState.requestId;
  autocompleteState.items=combineLocal();
  autocompleteState.selected=0;
  autocompleteState.message=autocompleteState.items.length?'':(isEmpty?'Type to search for files':'Searching files…');
  renderComposerAutocomplete();
  mentionSearchTimer=setTimeout(async()=>{
    const controller=new AbortController();
    mentionSearchController=controller;
    try{
      const url=`/api/files/search?cwd=${encodeURIComponent(cwd)}&query=${encodeURIComponent(query)}${isEmpty?'&includeEmpty=1':''}`;
      const response=await fetch(withBase(url),{cache:'no-store',signal:controller.signal});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||'File search unavailable');
      if(requestId!==autocompleteState.requestId||autocompleteState.match?.type!=='mention'||autocompleteState.match.query!==match.query||normalizePathKey(cwd)!==normalizePathKey(currentComposerCwd()))return;
      const files=(data.items||[]).slice(0,isEmpty?5:30).map(item=>{
        const parts=item.path.split('/');
        return {
          id:`${item.kind}:${item.path}`,
          source:item.kind,
          group:isEmpty?'Project files':'Files',
          path:item.path,
          title:parts.at(-1),
          description:parts.length>1?parts.slice(0,-1).join('/'):(item.kind==='folder'?'Folder':'File'),
          icon:item.kind==='folder'?'folderOpen':'file',
        };
      });
      const latest=buildLocalMentionGroups(needle,isEmpty);
      const seenFiles=new Set();
      const uniqueFiles=[];
      for(const item of [...changedFileSuggestions(isEmpty,needle),...files]){
        const key=item.path.toLowerCase();
        if(seenFiles.has(key))continue;
        seenFiles.add(key);
        uniqueFiles.push(item);
      }
      autocompleteState.items=[...uniqueFiles,...latest.agents,...latest.skills,...latest.plugins,...latest.tasks];
      autocompleteState.selected=0;
      autocompleteState.message=autocompleteState.items.length?'':(isEmpty?'Type to search for files':'No files, skills, or tasks found');
      renderComposerAutocomplete();
    }catch(error){
      if(error?.name==='AbortError'||requestId!==autocompleteState.requestId)return;
      autocompleteState.items=combineLocal();
      autocompleteState.message=autocompleteState.items.length?'':error.message;
      renderComposerAutocomplete();
    }
  },isEmpty?0:140);
}
function updateComposerAutocomplete(){
  const input=$('#prompt'),match=getComposerAutocomplete(input.value,input.selectionStart??input.value.length);
  if(!match){closeComposerAutocomplete();return}
  autocompleteState.match=match;
  autocompleteState.selected=0;
  if(match.type==='slash'){
    clearTimeout(mentionSearchTimer);mentionSearchController?.abort();mentionSearchController=null;
    autocompleteState.requestId++;
    const query=match.query.trim().toLowerCase();
    autocompleteState.items=slashCommandCatalog.filter(item=>(!item.requiresThread||state.active)&&(item.id.includes(query)||item.title.toLowerCase().includes(query)||t(item.title).toLowerCase().includes(query)));
    autocompleteState.message='';
    renderComposerAutocomplete();
    return;
  }
  searchMentionSuggestions(match);
}
function moveComposerAutocomplete(delta){if(!autocompleteState.items.length)return;autocompleteState.selected=(autocompleteState.selected+delta+autocompleteState.items.length)%autocompleteState.items.length;autocompleteState.selectedId=autocompleteState.items[autocompleteState.selected]?.id||'';renderComposerAutocomplete()}
function setPlanMode(active){state.planMode=Boolean(active);refreshComposerPlaceholder();syncPermissionControl();if(!$('#summaryPanel').hidden)syncSummaryPanel()}
function applyAutocompleteToken(match,replacement){const input=$('#prompt'),result=applyComposerSuggestion(input.value,match,replacement);input.value=result.text;input.setSelectionRange(result.cursor,result.cursor);resizePrompt()}
function mentionTokenValue(mention){
  if(mention.source==='file'||mention.source==='folder')return mention.path;
  if(mention.source==='skill')return mention.name||mention.title;
  return mention.title||mention.name||'';
}
function pruneRemovedMentions(){
  if(!state.composerMentions.length)return;
  const text=$('#prompt').value;
  const next=state.composerMentions.filter(mention=>{
    const token=mentionTokenValue(mention);
    if(!token)return true;
    return hasMentionTokenInText(text,token,mention.trigger||'@');
  });
  if(next.length!==state.composerMentions.length){
    state.composerMentions=next;
    renderContextTray();
  }
}
function renderContextTray(){
  const tray=$('#composerContextTray');
  tray.innerHTML='';
  for(const att of state.composerAttachments){
    const chip=document.createElement('div');
    chip.className='composer-context-chip composer-attachment-chip'+(att.kind==='image'?' is-image':'');
    chip.dataset.attachmentId=att.id;
    if(att.kind==='image'){
      const img=document.createElement('img');
      img.className='composer-attachment-thumb';
      img.alt=att.name;
      img.src=localImageUrl(att.path,state.config.defaultCwd||'');
      img.onclick=()=>openImageViewer(img.src,att.name,att.path);
      chip.append(img);
    }else{
      const iconWrap=document.createElement('span');
      iconWrap.innerHTML=fastIcon('paperclip');
      chip.append(iconWrap.firstElementChild);
    }
    const label=document.createElement('span');
    label.textContent=att.name;
    label.title=att.path;
    const remove=document.createElement('button');
    remove.type='button';
    remove.setAttribute('aria-label',`${t('Remove attachment')} ${att.name}`);
    remove.innerHTML=fastIcon('x');
    remove.onclick=()=>{
      if(submittingPrompt)return;
      if(att.path)void fetch(withBase(`/api/files/upload?path=${encodeURIComponent(att.path)}`),{method:'DELETE'}).catch(()=>{});
      state.composerAttachments=state.composerAttachments.filter(item=>item.id!==att.id);
      renderContextTray();
      resizePrompt();
      scheduleDraftSave();
    };
    chip.append(label,remove);
    tray.append(chip);
  }
  for(const mention of state.composerMentions){
    const chip=document.createElement('div');
    chip.className='composer-context-chip';
    chip.dataset.contextId=mention.id;
    const removeLabel=`${t('Remove')} ${mention.title}`;
    chip.innerHTML=`${fastIcon(mention.icon||'file')}<span data-i18n-ignore>${escapeHtml(mention.title)}</span><button type="button" aria-label="${escapeHtml(removeLabel)}">${fastIcon('x')}</button>`;
    chip.querySelector('button').onclick=()=>{
      const input=$('#prompt'),token=mentionTokenValue(mention);
      input.value=removeMentionFromText(input.value,token,mention.trigger||'@');
      state.composerMentions=state.composerMentions.filter(item=>item.id!==mention.id);
      renderContextTray();
      resizePrompt();
      scheduleDraftSave();
      input.focus();
    };
    tray.append(chip);
  }
  tray.hidden=!state.composerMentions.length&&!state.composerAttachments.length;
  syncComposerMenuOffset();
}
function composePromptWithAttachments(rawText,attachments=state.composerAttachments){
  const trimmed=String(rawText||'').trim();
  const lines=(attachments||[]).filter(a=>a?.kind!=='image').map(a=>`Attached file: ${JSON.stringify(a.path)}`);
  if(!lines.length)return trimmed;
  return trimmed?`${trimmed}\n${lines.join('\n')}`:lines.join('\n');
}
function imageAttachmentInputs(attachments=state.composerAttachments){
  return (attachments||[]).filter(a=>a?.kind==='image'&&typeof a.path==='string'&&a.path.trim()).map(a=>({type:'localImage',path:a.path}));
}
function clearAutocompleteToken(match){const input=$('#prompt');if(!match)return;const before=input.value.slice(0,match.start),after=input.value.slice(match.end).replace(/^[ \t]+/,'');input.value=(before+after).replace(/^\r?\n/,'');input.setSelectionRange(before.length,before.length);resizePrompt()}
function infoKvRow(label,value,{copyable=false,raw=false}={}){
  const row=document.createElement('div');row.className='info-kv-row';
  const lbl=document.createElement('span');lbl.className='info-kv-label';lbl.textContent=t(label);
  const val=document.createElement('span');val.className='info-kv-val';
  if(copyable){
    const code=document.createElement('code');if(raw)code.setAttribute('data-i18n-ignore','');code.textContent=value;val.append(code);
    const btn=document.createElement('button');btn.type='button';btn.className='info-copy-btn';btn.setAttribute('data-i18n-ui','');btn.textContent=t('Copy');
    btn.onclick=()=>copyTextWithFallback(value).then(ok=>{
      clearTimeout(copyButtonTimers.get(btn));
      btn.dataset.copied=ok?'true':'false';
      btn.textContent=t(ok?'Copied':'Copy failed');
      copyButtonTimers.set(btn,setTimeout(()=>{
        if(!btn.isConnected)return;
        delete btn.dataset.copied;
        btn.textContent=t('Copy');
      },1500));
    });
    val.append(btn);
  }else{
    if(raw)val.setAttribute('data-i18n-ignore','');
    val.textContent=value;
  }
  row.append(lbl,val);
  return row;
}
function openStatusDialog(){
  const dialog=$('#infoDialog'),title=$('#infoDialogTitle'),body=$('#infoDialogBody'),refreshBtn=$('#infoDialogRefresh');
  if(!dialog)return;
  infoDialogMode='status';
  const reqId=infoDialogRequestGate.next();
  const isCurrent=()=>dialog.open&&infoDialogMode==='status'&&infoDialogRequestGate.isCurrent(reqId);
  title.textContent=t('Status');
  refreshBtn.hidden=false;
  const render=()=>{
    const frag=document.createDocumentFragment();
    const active=state.active;
    if(active?.id)frag.append(infoKvRow('Task ID',active.id,{copyable:true,raw:true}));
    const modelText=modelDisplay(selectedModel())||'—';
    const effortText=state.modelHasEffortOptions&&state.selectedEffort?reasoningLabel(state.selectedEffort):'';
    const modelRow=infoKvRow('Model',modelText,{raw:true});
    if(effortText){
      const valEl=modelRow.querySelector('.info-kv-val');
      const eff=document.createElement('span');eff.className='info-kv-nowrap';eff.textContent=`· ${effortText}`;
      valEl.append(eff);
    }
    frag.append(modelRow);
    const rawUsage=active?.id?state.tokenUsage.get(active.id):null;
    const usage=contextUsageValue(rawUsage);
    if(usage){
      const usedK=Math.round(usage.usedTokens/1000),winK=Math.round(usage.contextWindow/1000);
      frag.append(infoKvRow('Context',`${Math.round(usage.percent)}% (${usedK}k / ${winK}k)`,{raw:true}));
    }
    const totalTokens=Number(rawUsage?.total?.totalTokens)||0;
    const totalInput=Number(rawUsage?.total?.inputTokens)||0;
    const totalCached=Number(rawUsage?.total?.cachedInputTokens)||0;
    if(totalTokens>0){
      const cachePct=totalInput>0&&totalCached>=0?Math.max(0,Math.min(100,totalCached<totalInput?Math.floor(totalCached/totalInput*100):100)):null;
      frag.append(infoKvRow('Tokens',`${formatCompactTokens(totalTokens)} tok${cachePct!==null?` · ${t('Cache hit')} ${cachePct}%`:''}`,{raw:true}));
    }
    const windows=state.account?.type==='chatgpt'?[accountUsage?.primary,accountUsage?.secondary]:[];
    for(const [mins,label] of [[300,'5 hours'],[10080,'Weekly']]){
      const win=windows.find(w=>w?.windowDurationMins===mins);
      if(Number.isFinite(win?.usedPercent)){
        const rem=Math.max(0,Math.min(100,100-win.usedPercent));
        const pct=new Intl.NumberFormat(document.documentElement.lang,{style:'percent',maximumFractionDigits:1}).format(rem/100);
        frag.append(infoKvRow(label,t('Remaining {pct}',{pct}),{raw:true}));
      }
    }
    const projPath=active?.cwd?shortPath(active.cwd):($('#projectPath')?.textContent||'');
    if(projPath)frag.append(infoKvRow('Project',projPath,{raw:true}));
    body.replaceChildren(frag);
  };
  refreshBtn.onclick=async()=>{
    render();
    if(state.active?.id)await loadThreadUsage(state.active.id).catch(()=>{});
    if(state.account?.type==='chatgpt')await loadAccountUsage().catch(()=>{});
    if(isCurrent())render();
  };
  render();
  if(!dialog.open)dialog.showModal();
  if(state.active?.id)void loadThreadUsage(state.active.id).then(()=>{if(isCurrent())render()});
  if(state.account?.type==='chatgpt')void loadAccountUsage().then(()=>{if(isCurrent())render()});
}
const MCP_STATUS_LABEL={
  connected:'Connected',
  notStarted:'Not started',
  starting:'Starting',
  authenticationRequired:'Authentication required',
  failed:'Failed',
  cancelled:'Cancelled',
  disabled:'Disabled',
};
const MCP_AUTH_LABEL={
  unknown:'Unknown',
  unsupported:'Unsupported',
  notLoggedIn:'Not logged in',
  bearerToken:'Bearer token',
  oAuth:'OAuth',
};
async function openMcpDialog(){
  const dialog=$('#infoDialog'),title=$('#infoDialogTitle'),body=$('#infoDialogBody'),refreshBtn=$('#infoDialogRefresh');
  if(!dialog)return;
  infoDialogMode='mcp';
  title.textContent=t('MCP servers');
  refreshBtn.hidden=false;
  const load=async()=>{
    const reqId=infoDialogRequestGate.next();
    const isCurrent=()=>dialog.open&&infoDialogMode==='mcp'&&infoDialogRequestGate.isCurrent(reqId);
    const loading=document.createElement('div');loading.className='list-state';loading.textContent=t('Loading MCP status…');
    body.replaceChildren(loading);
    try{
      const baseParams={detail:'toolsAndAuthOnly'};
      let useThreadId=Boolean(state.active?.id&&state.active.status?.type!=='notLoaded');
      const fetchPage=async(cursor)=>{
        const params={...baseParams,...(cursor?{cursor}:{})};
        if(useThreadId){
          try{return await rpc('mcpServerStatus/list',{...params,threadId:state.active.id})}
          catch(err){
            const msg=String(err?.message||'');
            if(bridgeErrorCode(err)===THREAD_NOT_FOUND||/thread not found|not loaded|no (?:active )?thread|unknown thread/i.test(msg)){
              useThreadId=false;
              return await rpc('mcpServerStatus/list',params);
            }
            throw err;
          }
        }
        return await rpc('mcpServerStatus/list',params);
      };
      const servers=[];
      const seenCursors=new Set();
      let cursor=null;
      for(let page=0;page<10;page+=1){
        const res=await fetchPage(cursor);
        if(!isCurrent())return;
        if(Array.isArray(res?.data))servers.push(...res.data);
        const next=typeof res?.nextCursor==='string'&&res.nextCursor?res.nextCursor:null;
        if(!next||seenCursors.has(next))break;
        seenCursors.add(next);
        cursor=next;
      }
      if(!servers.length){
        const empty=document.createElement('div');empty.className='list-state';empty.textContent=t('No MCP servers configured');
        const actions=document.createElement('div');actions.className='info-goal-actions';
        const reloadBtn=document.createElement('button');reloadBtn.type='button';reloadBtn.className='folder-cancel';reloadBtn.textContent=t('Reload MCP');
        reloadBtn.onclick=async()=>{
          reloadBtn.disabled=true;
          try{await rpc('config/mcpServer/reload',{});toast(t('MCP reloaded'));if(isCurrent())await load()}
          catch(err){if(!err?.silentTransportSwitch)toast(`${t('Could not reload MCP')}: ${err.message}`,4500)}
          finally{if(reloadBtn.isConnected)reloadBtn.disabled=false}
        };
        actions.append(reloadBtn);
        body.replaceChildren(empty,actions);return;
      }
      const frag=document.createDocumentFragment();
      for(const s of servers){
        const card=document.createElement('div');card.className='mcp-server-row';
        const head=document.createElement('div');head.className='mcp-server-head';
        const name=document.createElement('span');name.className='mcp-server-name';name.setAttribute('data-i18n-ignore','');name.textContent=s.serverInfo?.title||s.name||'MCP';
        const statusKey=s.runtimeStatus||'notStarted';
        const badge=document.createElement('span');badge.className=`mcp-badge is-${statusKey}`;badge.textContent=t(MCP_STATUS_LABEL[statusKey]||statusKey);
        head.append(name,badge);
        card.append(head);
        const meta=document.createElement('div');meta.className='mcp-server-meta';
        const toolCount=Number.isInteger(s.toolCount)?s.toolCount:(s.tools&&typeof s.tools==='object'?Object.keys(s.tools).length:0);
        const parts=[t(MCP_AUTH_LABEL[s.authStatus]||s.authStatus||'Unknown')];
        if(toolCount>0)parts.push(t(toolCount===1?'{count} tool':'{count} tools',{count:toolCount}));
        if(s.serverInfo?.version)parts.push(`v${s.serverInfo.version}`);
        meta.textContent=parts.join(' · ');
        card.append(meta);
        if(s.toolsError){
          const err=document.createElement('div');err.className='mcp-server-error';err.setAttribute('data-i18n-ignore','');
          err.textContent=String(s.toolsError).slice(0,260);
          card.append(err);
        }
        frag.append(card);
      }
      const actions=document.createElement('div');actions.className='info-goal-actions';
      const reloadBtn=document.createElement('button');reloadBtn.type='button';reloadBtn.className='folder-cancel';reloadBtn.textContent=t('Reload MCP');
      reloadBtn.onclick=async()=>{
        reloadBtn.disabled=true;
        try{await rpc('config/mcpServer/reload',{});toast(t('MCP reloaded'));if(isCurrent())await load()}
        catch(err){if(!err?.silentTransportSwitch)toast(`${t('Could not reload MCP')}: ${err.message}`,4500)}
        finally{if(reloadBtn.isConnected)reloadBtn.disabled=false}
      };
      actions.append(reloadBtn);
      frag.append(actions);
      body.replaceChildren(frag);
    }catch(error){
      if(!isCurrent())return;
      const empty=document.createElement('div');empty.className='list-state';
      empty.textContent=error?.message?`${t('Could not load MCP status')}: ${error.message}`:t('Could not load MCP status');
      body.replaceChildren(empty);
    }
  };
  refreshBtn.onclick=()=>void load();
  if(!dialog.open)dialog.showModal();
  await load();
}
async function runCompactCommand(){
  if(!state.connected){toast(t('Connecting to Codex… Please wait.'));return}
  if(!state.active?.id){toast(t('Start a conversation first'));return}
  if(submittingPrompt){toast(t('Please wait for the current request to finish.'));return}
  toast(t('Compacting context…'));
  try{
    if(state.active.canAcceptDirectInput!==true)await resumeActiveThread();
    await rpc('thread/compact/start',{threadId:state.active.id});
    toast(t('Context compaction started'));
    scheduleActiveThreadSync(500);
  }catch(error){
    if(!error?.silentTransportSwitch)toast(`${t('Could not compact context')}: ${error.message}`,5200);
  }
}
function insertSkillIntoComposer(skill){
  const input=$('#prompt');
  if(!input||!skill?.name||!skill?.path)return;
  const current=input.value;
  const start=input.selectionStart??current.length;
  const end=input.selectionEnd??start;
  const prefix=start>0&&!/\s$/.test(current.slice(0,start))?' ':'';
  const suffix=end<current.length&&/^\s/.test(current.slice(end))?'':' ';
  const token=`$${skill.name}`;
  input.value=current.slice(0,start)+prefix+token+suffix+current.slice(end);
  const nextPos=start+prefix.length+token.length+suffix.length;
  input.setSelectionRange(nextPos,nextPos);
  const entry={id:skill.uid||`skill:${skill.name}`,source:'skill',trigger:'$',name:skill.name,path:skill.path,title:skill.displayName||skill.name,icon:'command'};
  if(!state.composerMentions.some(m=>m.id===entry.id))state.composerMentions.push(entry);
  renderContextTray();
  resizePrompt();
  scheduleDraftSave();
  requestAnimationFrame(()=>input.focus());
}
function insertNamedMentionIntoComposer(entry){
  const input=$('#prompt');
  if(!input||!entry?.title)return;
  const current=input.value;
  const start=input.selectionStart??current.length;
  const end=input.selectionEnd??start;
  const prefix=start>0&&!/\s$/.test(current.slice(0,start))?' ':'';
  const suffix=end<current.length&&/^\s/.test(current.slice(end))?'':' ';
  const token=`@${entry.title}`;
  input.value=current.slice(0,start)+prefix+token+suffix+current.slice(end);
  const nextPos=start+prefix.length+token.length+suffix.length;
  input.setSelectionRange(nextPos,nextPos);
  const record={...entry,trigger:'@'};
  if(!state.composerMentions.some(m=>m.id===record.id))state.composerMentions.push(record);
  renderContextTray();
  resizePrompt();
  scheduleDraftSave();
  requestAnimationFrame(()=>input.focus());
}
async function openSkillsDialog(){
  const dialog=$('#infoDialog'),title=$('#infoDialogTitle'),body=$('#infoDialogBody'),refreshBtn=$('#infoDialogRefresh');
  if(!dialog)return;
  infoDialogMode='skills';
  title.textContent=t('Skills');
  refreshBtn.hidden=false;
  const load=async(force=false)=>{
    const reqId=infoDialogRequestGate.next();
    const isCurrent=()=>dialog.open&&infoDialogMode==='skills'&&infoDialogRequestGate.isCurrent(reqId);
    const loading=document.createElement('div');loading.className='list-state';loading.textContent=t('Loading skills…');
    body.replaceChildren(loading);
    const items=await ensureSkillsCatalog({force});
    if(!isCurrent())return;
    const enabled=items.filter(s=>s.enabled!==false);
    if(!enabled.length){
      const empty=document.createElement('div');empty.className='list-state';
      empty.textContent=skillsCatalog.error?`${t('Could not load skills')}: ${skillsCatalog.error}`:t('No skills available');
      body.replaceChildren(empty);return;
    }
    const frag=document.createDocumentFragment();
    for(const s of enabled){
      const card=document.createElement('button');card.type='button';card.className='mcp-server-row info-selectable-row';
      const head=document.createElement('div');head.className='mcp-server-head';
      const name=document.createElement('span');name.className='mcp-server-name';name.setAttribute('data-i18n-ignore','');name.textContent=s.displayName||s.name;
      const badge=document.createElement('span');badge.className='mcp-badge is-connected';badge.textContent=t(skillScopeLabel(s.scope,s.pluginId));
      head.append(name,badge);
      card.append(head);
      if(s.description){
        const meta=document.createElement('div');meta.className='mcp-server-meta';meta.setAttribute('data-i18n-ignore','');meta.textContent=s.description;
        card.append(meta);
      }
      card.onclick=()=>{dialog.close();insertSkillIntoComposer(s)};
      frag.append(card);
    }
    body.replaceChildren(frag);
  };
  refreshBtn.onclick=()=>void load(true);
  if(!dialog.open)dialog.showModal();
  await load(false);
}
async function openPluginsDialog(){
  const dialog=$('#infoDialog'),title=$('#infoDialogTitle'),body=$('#infoDialogBody'),refreshBtn=$('#infoDialogRefresh');
  if(!dialog)return;
  infoDialogMode='plugins';
  title.textContent=t('Plugins');
  refreshBtn.hidden=false;
  const load=async(force=false)=>{
    const reqId=infoDialogRequestGate.next();
    const isCurrent=()=>dialog.open&&infoDialogMode==='plugins'&&infoDialogRequestGate.isCurrent(reqId);
    const loading=document.createElement('div');loading.className='list-state';loading.textContent=t('Loading plugins…');
    body.replaceChildren(loading);
    const catalog=await ensurePluginsCatalog({force});
    if(!isCurrent())return;
    if(!catalog.items.length&&!catalog.apps.length){
      const empty=document.createElement('div');empty.className='list-state';
      empty.textContent=catalog.error?`${t('Could not load plugins')}: ${catalog.error}`:t('No plugins or apps installed');
      body.replaceChildren(empty);return;
    }
    const frag=document.createDocumentFragment();
    for(const p of catalog.items){
      const card=document.createElement('button');card.type='button';card.className='mcp-server-row info-selectable-row';
      const head=document.createElement('div');head.className='mcp-server-head';
      const name=document.createElement('span');name.className='mcp-server-name';name.setAttribute('data-i18n-ignore','');name.textContent=p.displayName||p.name;
      const badge=document.createElement('span');badge.className=`mcp-badge ${p.enabled?'is-connected':'is-disabled'}`;badge.textContent=t(p.enabled?'Plugin':'Disabled');
      head.append(name,badge);
      card.append(head);
      const meta=document.createElement('div');meta.className='mcp-server-meta';meta.setAttribute('data-i18n-ignore','');
      meta.textContent=[p.version?`v${p.version}`:'',p.shortDescription||p.marketplace||''].filter(Boolean).join(' · ');
      if(meta.textContent)card.append(meta);
      if(p.enabled)card.onclick=()=>{dialog.close();insertNamedMentionIntoComposer({id:`plugin:${p.id}`,source:'plugin',pluginId:p.id,name:p.displayName||p.name,title:p.displayName||p.name,icon:'globe'})};
      else card.disabled=true;
      frag.append(card);
    }
    for(const a of catalog.apps){
      const card=document.createElement('button');card.type='button';card.className='mcp-server-row info-selectable-row';
      const head=document.createElement('div');head.className='mcp-server-head';
      const name=document.createElement('span');name.className='mcp-server-name';name.setAttribute('data-i18n-ignore','');name.textContent=a.name;
      const badge=document.createElement('span');badge.className=`mcp-badge ${a.callable?'is-connected':'is-notStarted'}`;badge.textContent=t(a.callable?'App':'Disabled');
      head.append(name,badge);
      card.append(head);
      if(a.enabled)card.onclick=()=>{dialog.close();insertNamedMentionIntoComposer({id:`app:${a.id}`,source:'app',appId:a.id,name:a.name,title:a.name,icon:'globe'})};
      else card.disabled=true;
      frag.append(card);
    }
    body.replaceChildren(frag);
  };
  refreshBtn.onclick=()=>void load(true);
  if(!dialog.open)dialog.showModal();
  await load(false);
}
async function runReviewCommand(targetOrInstructions=''){
  if(!state.connected){toast(t('Connecting to Codex… Please wait.'));return}
  if(!state.active?.id){toast(t('Start a conversation first'));return}
  if(submittingPrompt){toast(t('Please wait for the current request to finish.'));return}
  let target;
  if(targetOrInstructions&&typeof targetOrInstructions==='object'){
    target=targetOrInstructions;
  }else{
    const instructions=String(targetOrInstructions||'').trim();
    target=instructions?{type:'custom',instructions}:{type:'uncommittedChanges'};
  }
  const threadId=state.active.id;
  toast(t('Starting code review…'));
  try{
    if(state.active.canAcceptDirectInput!==true)await resumeActiveThread();
    if(state.active?.id!==threadId)return false;
    await rpc('review/start',{threadId,delivery:'inline',target});
    toast(t('Code review started'));
    scheduleActiveThreadSync(300);
    return true;
  }catch(error){
    if(!error?.silentTransportSwitch)toast(`${t('Could not start review')}: ${error.message}`,5200);
    return false;
  }
}
function openReviewDialog(){
  if(!state.connected){toast(t('Connecting to Codex… Please wait.'));return}
  if(!state.active?.id){toast(t('Start a conversation first'));return}
  const dialog=$('#infoDialog'),title=$('#infoDialogTitle'),body=$('#infoDialogBody'),refreshBtn=$('#infoDialogRefresh');
  if(!dialog)return;
  infoDialogRequestGate.next();
  infoDialogMode='review';
  title.textContent=t('Code review');
  refreshBtn.hidden=true;
  const form=document.createElement('form');form.className='info-goal-form';
  const modeGroup=document.createElement('div');modeGroup.className='info-field-group';
  const modeLabel=document.createElement('label');modeLabel.className='info-field-label';modeLabel.htmlFor='infoReviewTarget';modeLabel.textContent=t('Review target');
  const select=document.createElement('select');select.id='infoReviewTarget';select.className='info-select';
  for(const [val,txt] of [['uncommittedChanges','Uncommitted changes'],['baseBranch','Base branch'],['commit','Commit SHA'],['custom','Custom instructions']]){
    const opt=document.createElement('option');opt.value=val;opt.textContent=t(txt);select.append(opt);
  }
  modeGroup.append(modeLabel,select);
  const extra=document.createElement('div');extra.className='info-field-group';
  const rawBranch=state.workspaceContext?.branch||'';
  const branchInput=document.createElement('input');branchInput.type='text';branchInput.className='info-input';branchInput.placeholder='main';branchInput.value=rawBranch&&rawBranch!=='No branch'?rawBranch:'';
  const commitInput=document.createElement('input');commitInput.type='text';commitInput.className='info-input';commitInput.placeholder='abc1234';
  const commitTitle=document.createElement('input');commitTitle.type='text';commitTitle.className='info-input';commitTitle.placeholder=t('Commit title (optional)');
  const customInput=document.createElement('textarea');customInput.rows=3;customInput.maxLength=4000;customInput.placeholder=t('Custom instructions');
  const syncFields=()=>{
    extra.replaceChildren();
    if(select.value==='baseBranch'){
      const l=document.createElement('label');l.className='info-field-label';l.textContent=t('Branch name');
      extra.append(l,branchInput);
    }else if(select.value==='commit'){
      const l1=document.createElement('label');l1.className='info-field-label';l1.textContent=t('Commit SHA');
      const l2=document.createElement('label');l2.className='info-field-label';l2.textContent=t('Commit title (optional)');
      extra.append(l1,commitInput,l2,commitTitle);
    }else if(select.value==='custom'){
      const l=document.createElement('label');l.className='info-field-label';l.textContent=t('Custom instructions');
      extra.append(l,customInput);
    }
    extra.hidden=select.value==='uncommittedChanges';
  };
  select.onchange=syncFields;
  syncFields();
  const actions=document.createElement('div');actions.className='info-goal-actions';
  const cancelBtn=document.createElement('button');cancelBtn.type='button';cancelBtn.className='folder-cancel';cancelBtn.textContent=t('Cancel');cancelBtn.onclick=()=>dialog.close();
  const submitBtn=document.createElement('button');submitBtn.type='submit';submitBtn.className='folder-confirm';submitBtn.textContent=t('Start review');
  form.onsubmit=async event=>{
    event.preventDefault();
    let target={type:'uncommittedChanges'};
    if(select.value==='baseBranch'){
      const branch=branchInput.value.trim();
      if(!branch){toast(t('Enter a branch name'));branchInput.focus();return}
      target={type:'baseBranch',branch};
    }else if(select.value==='commit'){
      const sha=commitInput.value.trim();
      if(!/^[0-9a-f]{4,64}$/i.test(sha)){toast(t('Invalid commit SHA'));commitInput.focus();return}
      const ctitle=commitTitle.value.trim();
      target={type:'commit',sha,...(ctitle?{title:ctitle}:{})};
    }else if(select.value==='custom'){
      const instructions=customInput.value.trim();
      if(!instructions){toast(t('Enter review instructions'));customInput.focus();return}
      target={type:'custom',instructions};
    }
    submitBtn.disabled=true;
    const ok=await runReviewCommand(target);
    if(submitBtn.isConnected)submitBtn.disabled=false;
    if(ok&&dialog.open&&infoDialogMode==='review')dialog.close();
  };
  actions.append(cancelBtn,submitBtn);
  form.append(modeGroup,extra,actions);
  body.replaceChildren(form);
  if(!dialog.open)dialog.showModal();
  requestAnimationFrame(()=>select.focus());
}
async function setThreadGoalObjective(objective,targetThreadId=state.active?.id||'',{status='active',tokenBudget=null}={}){
  if(!state.connected){toast(t('Connecting to Codex… Please wait.'));return false}
  if(!targetThreadId){toast(t('Start a conversation first'));return false}
  const clean=String(objective||'').trim();
  if(!clean){toast(t('Enter a goal first'));return false}
  const payload={threadId:targetThreadId,objective:clean,status};
  if(tokenBudget!==null&&tokenBudget!==undefined&&tokenBudget!==''){
    const parsed=Number(tokenBudget);
    if(!Number.isSafeInteger(parsed)||parsed<=0||parsed>100_000_000){toast(t('Token budget must be between 1 and 100,000,000'));return false}
    payload.tokenBudget=parsed;
  }
  try{
    await rpc('thread/goal/set',payload);
    toast(t('Goal updated'));
    return true;
  }catch(error){
    if(!error?.silentTransportSwitch)toast(`${t('Could not update goal')}: ${error.message}`,5200);
    return false;
  }
}
async function openGoalDialog(){
  const threadId=state.active?.id||'';
  if(!threadId){toast(t('Start a conversation first'));return}
  const dialog=$('#infoDialog'),title=$('#infoDialogTitle'),body=$('#infoDialogBody'),refreshBtn=$('#infoDialogRefresh');
  if(!dialog)return;
  infoDialogMode='goal';
  title.textContent=t('Goal');
  refreshBtn.hidden=false;
  const load=async()=>{
    const reqId=infoDialogRequestGate.next();
    const isCurrent=()=>dialog.open&&infoDialogMode==='goal'&&infoDialogRequestGate.isCurrent(reqId)&&state.active?.id===threadId;
    const loading=document.createElement('div');loading.className='list-state';loading.textContent=t('Loading goal…');
    body.replaceChildren(loading);
    let current=null;
    try{
      const res=await rpc('thread/goal/get',{threadId});
      current=res?.goal||res||null;
    }catch(error){
      if(!isCurrent())return;
      const errWrap=document.createElement('div');errWrap.className='list-state';
      errWrap.textContent=error?.message?`${t('Could not load goal')}: ${error.message}`:t('Could not load goal');
      const retry=document.createElement('button');retry.type='button';retry.className='folder-cancel';retry.textContent=t('Retry');
      retry.onclick=()=>void load();
      body.replaceChildren(errWrap,retry);
      return;
    }
    if(!isCurrent())return;
    const form=document.createElement('form');form.className='info-goal-form';
    const label=document.createElement('label');label.className='info-field-label';label.htmlFor='infoGoalInput';label.textContent=t('Goal');
    const textarea=document.createElement('textarea');textarea.id='infoGoalInput';textarea.rows=3;textarea.maxLength=4000;
    textarea.placeholder=t('Describe your goal, define measurable outcomes for best results');
    textarea.value=typeof current?.objective==='string'?current.objective:'';
    const metaRow=document.createElement('div');metaRow.className='info-field-row';
    const statusGroup=document.createElement('div');statusGroup.className='info-field-group';
    const statusLabel=document.createElement('label');statusLabel.className='info-field-label';statusLabel.htmlFor='infoGoalStatus';statusLabel.textContent=t('Goal status');
    const statusSelect=document.createElement('select');statusSelect.id='infoGoalStatus';statusSelect.className='info-select';
    for(const [val,txt] of [['active','Active'],['paused','Paused'],['blocked','Blocked'],['complete','Complete']]){
      const opt=document.createElement('option');opt.value=val;opt.textContent=t(txt);statusSelect.append(opt);
    }
    statusSelect.value=['active','paused','blocked','complete'].includes(current?.status)?current.status:'active';
    statusGroup.append(statusLabel,statusSelect);
    const budgetGroup=document.createElement('div');budgetGroup.className='info-field-group';
    const budgetLabel=document.createElement('label');budgetLabel.className='info-field-label';budgetLabel.htmlFor='infoGoalBudget';budgetLabel.textContent=`${t('Token budget')} (${t('Optional')})`;
    const budgetInput=document.createElement('input');budgetInput.id='infoGoalBudget';budgetInput.type='number';budgetInput.min='1';budgetInput.max='100000000';budgetInput.step='1';budgetInput.className='info-input';
    budgetInput.placeholder=t('Optional');
    if(Number.isSafeInteger(current?.tokenBudget)&&current.tokenBudget>0)budgetInput.value=String(current.tokenBudget);
    budgetGroup.append(budgetLabel,budgetInput);
    metaRow.append(statusGroup,budgetGroup);
    const actions=document.createElement('div');actions.className='info-goal-actions';
    const clearBtn=document.createElement('button');clearBtn.type='button';clearBtn.className='folder-cancel';clearBtn.textContent=t('Clear goal');
    clearBtn.hidden=!textarea.value;
    clearBtn.onclick=async()=>{
      clearBtn.disabled=true;
      try{
        await rpc('thread/goal/clear',{threadId});
        if(!isCurrent())return;
        toast(t('Goal cleared'));
        textarea.value='';budgetInput.value='';statusSelect.value='active';clearBtn.hidden=true;
      }catch(error){
        if(!error?.silentTransportSwitch)toast(`${t('Could not clear goal')}: ${error.message}`,5200);
      }finally{if(clearBtn.isConnected)clearBtn.disabled=false}
    };
    const saveBtn=document.createElement('button');saveBtn.type='submit';saveBtn.className='folder-confirm';saveBtn.textContent=t('Save');
    form.onsubmit=async event=>{
      event.preventDefault();
      saveBtn.disabled=true;
      const ok=await setThreadGoalObjective(textarea.value,threadId,{status:statusSelect.value,tokenBudget:budgetInput.value.trim()||null});
      if(saveBtn.isConnected)saveBtn.disabled=false;
      if(ok&&isCurrent())dialog.close();
    };
    actions.append(clearBtn,saveBtn);
    form.append(label,textarea,metaRow,actions);
    body.replaceChildren(form);
    requestAnimationFrame(()=>textarea.focus());
  };
  refreshBtn.onclick=()=>void load();
  if(!dialog.open)dialog.showModal();
  await load();
}
const DIRECT_SLASH_COMMANDS=new Set(slashCommandCatalog.filter(item=>item.id!=='init').map(item=>item.id));
function executeSlashCommand(id,args='',{fromAutocomplete=false,match=null}={}){
  if(id==='init'){
    if(fromAutocomplete&&match)applyAutocompleteToken(match,'/init');
    closeComposerAutocomplete();
    requestAnimationFrame(()=>$('#prompt').focus());
    return true;
  }
  if(id==='mention'){
    const input=$('#prompt');
    if(fromAutocomplete&&match){
      const result=applyComposerSuggestion(input.value,match,'@');
      const hasTrailingSpace=result.cursor>0&&result.text[result.cursor-1]===' ';
      const cursor=hasTrailingSpace?result.cursor-1:result.cursor;
      input.value=hasTrailingSpace?(result.text.slice(0,cursor)+result.text.slice(result.cursor)):result.text;
      input.setSelectionRange(cursor,cursor);
      resizePrompt();
    }else if(input){
      input.value='@';
      input.setSelectionRange(1,1);
      resizePrompt();
    }
    requestAnimationFrame(()=>{input?.focus();updateComposerAutocomplete()});
    return true;
  }
  if(!fromAutocomplete&&['diff','review','compact','fork','rename','archive','goal'].includes(id)&&!state.active?.id){
    toast(t('Start a conversation first'));
    return false;
  }
  if(fromAutocomplete&&match)clearAutocompleteToken(match);
  closeComposerAutocomplete();
  if(id==='plan'){
    setPlanMode(!state.planMode);
    if(state.planMode)void ensureSkillsCatalog();
    toast(t(state.planMode?'Plan mode enabled':'Plan mode disabled'));
    requestAnimationFrame(()=>$('#prompt').focus());
  }else if(id==='model'){
    openModelMenu('models');
  }else if(id==='reasoning'){
    openModelMenu('main');
  }else if(id==='permissions'){
    openPermissionMenu();
  }else if(id==='project'){
    openFolderPicker();
  }else if(id==='new'){
    startNewTask();
  }else if(id==='attach'){
    $('#composerFileInput')?.click();
  }else if(id==='skills'){
    void openSkillsDialog();
  }else if(id==='plugins'){
    void openPluginsDialog();
  }else if(id==='mcp'){
    void openMcpDialog();
  }else if(id==='diff'){
    if(!state.active?.id)toast(t('Start a conversation first'));
    else openReviewPanel(diffForTurn(activeTurnId())||state.activeReview);
  }else if(id==='review'){
    if(args.trim())void runReviewCommand(args);
    else openReviewDialog();
  }else if(id==='compact'){
    void runCompactCommand();
  }else if(id==='fork'){
    if(!state.active?.id)toast(t('Start a conversation first'));
    else void forkThreadToNewChat(state.active);
  }else if(id==='rename'){
    if(!state.active?.id)toast(t('Start a conversation first'));
    else openRenameDialog(state.active);
  }else if(id==='archive'){
    if(!state.active?.id)toast(t('Start a conversation first'));
    else void setThreadArchived(state.active,true);
  }else if(id==='goal'){
    if(args)void setThreadGoalObjective(args,state.active?.id||'');
    else void openGoalDialog();
  }else if(id==='status'){
    openStatusDialog();
  }else if(id==='help'){
    openSettings('keyboard-shortcuts');
  }else{
    return false;
  }
  return true;
}
function waitForSkillsWithTimeout(timeoutMs=1500){
  let timer=null;
  const limit=new Promise(r=>{timer=setTimeout(r,timeoutMs)});
  return Promise.race([ensureSkillsCatalog(),limit]).finally(()=>{if(timer)clearTimeout(timer)});
}
function buildComposerTurnInput(rawText,mentions=[],{planMode=false,attachments=[]}={}){
  const cwdKey=normalizePathKey(currentComposerCwd());
  const activeMentions=Array.isArray(mentions)?mentions.filter(m=>{
    if(!m)return false;
    const token=mentionTokenValue(m);
    return !token||hasMentionTokenInText(rawText,token,m.trigger||'@');
  }):[];
  const contextLines=[];
  const seenSkills=new Set();
  const skillInputs=[];
  const imgInputs=imageAttachmentInputs(attachments);
  let hasNonTextMeta=imgInputs.length>0;
  for(const m of activeMentions){
    if(m.source==='skill'&&m.name&&m.path){
      hasNonTextMeta=true;
      const key=m.path.toLowerCase();
      if(!seenSkills.has(key)){seenSkills.add(key);skillInputs.push({type:'skill',name:m.name,path:m.path})}
    }else if(m.source==='task'&&m.threadId){
      contextLines.push(`[Referenced task: "${m.title}" (id: ${m.threadId})]`);
    }else if(m.source==='agent'&&m.threadId){
      contextLines.push(`[Tagged agent: "${m.title}" (id: ${m.threadId})]`);
    }else if(m.source==='plugin'&&m.pluginId){
      contextLines.push(`[Selected plugin: ${m.name||m.title} (${m.pluginId})]`);
    }else if(m.source==='app'&&m.appId){
      contextLines.push(`[Selected app: ${m.name||m.title} (${m.appId})]`);
    }
  }
  let planFallbackText='';
  if(planMode){
    hasNonTextMeta=true;
    const planSkill=skillsCatalog.cwd===cwdKey
      ?skillsCatalog.items.find(s=>s.enabled!==false&&(s.name==='plan:plan'||s.name==='plan'))
      :null;
    if(planSkill?.path){
      const key=planSkill.path.toLowerCase();
      if(!seenSkills.has(key)){seenSkills.add(key);skillInputs.push({type:'skill',name:planSkill.name,path:planSkill.path})}
    }else{
      planFallbackText='[Plan mode: inspect carefully and present a clear step-by-step plan before making any code edits.]';
    }
  }
  const fullText=contextLines.length?`${rawText}\n\n${contextLines.join('\n')}`:rawText;
  const inputItems=[];
  if(fullText)inputItems.push({type:'text',text:fullText});
  inputItems.push(...imgInputs,...skillInputs);
  if(planFallbackText)inputItems.push({type:'text',text:planFallbackText});
  return {displayText:fullText,claimText:textFromInput(inputItems),inputItems,hasNonTextMeta,imageInputs:imgInputs};
}
function selectComposerAutocomplete(index=autocompleteState.selected){
  const item=autocompleteState.items[index],match=autocompleteState.match;
  if(!item||!match)return;
  const id=item.id;
  if(item.source==='action'&&id==='choose-project'){
    closeComposerAutocomplete();
    openFolderPicker();
    return;
  }
  if(item.source==='file'||item.source==='folder'){
    applyAutocompleteToken(match,`@${item.path}`);
    if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item,trigger:'@'});
    renderContextTray();
    closeComposerAutocomplete();
    requestAnimationFrame(()=>$('#prompt').focus());
    return;
  }
  if(item.source==='skill'){
    const trigger=match.type==='skill'?'$':'@';
    applyAutocompleteToken(match,`${trigger}${item.name}`);
    if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item,trigger});
    renderContextTray();
    closeComposerAutocomplete();
    requestAnimationFrame(()=>$('#prompt').focus());
    return;
  }
  if(item.source==='task'||item.source==='agent'||item.source==='plugin'||item.source==='app'){
    applyAutocompleteToken(match,`@${item.title}`);
    if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item,trigger:'@'});
    renderContextTray();
    closeComposerAutocomplete();
    requestAnimationFrame(()=>$('#prompt').focus());
    return;
  }
  executeSlashCommand(id,'',{fromAutocomplete:true,match});
}
function handlePromptInput(){resizePrompt();pruneRemovedMentions();updateComposerAutocomplete();scheduleDraftSave()}
function handlePromptKeydown(event) {
  // Some browsers report an IME key as 229 at the composition boundary.
  if (event.isComposing || event.keyCode === 229) return;
  if (!$('#composerAutocomplete').hidden) {
    if (autocompleteState.items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      moveComposerAutocomplete(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (autocompleteState.items.length && ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab')) {
      event.preventDefault();
      selectComposerAutocomplete();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeComposerAutocomplete();
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
}
async function resumeActiveThread() {
  if (!state.active) return null;
  const threadId = state.active.id, generation = activeThreadSyncGeneration;
  const resumed = await resumeThreadOnce(threadId);
  if (generation !== activeThreadSyncGeneration || threadId !== state.active?.id) return null;
  const {model:localModel,reasoningEffort:localEffort}=state.active;
  const acceptsDirectInput=resumed?.thread&&typeof resumed.thread.canAcceptDirectInput==='boolean'
    ?resumed.thread.canAcceptDirectInput
    :Boolean(resumed?.thread?.id);
  state.active = {...state.active, ...(resumed?.thread || {}), turns: state.active.turns, canAcceptDirectInput: acceptsDirectInput};
  if (state.modelDirtyForThread) {
    state.active.model = localModel;
    state.active.reasoningEffort = localEffort;
  }
  renderHeader();
  return resumed;
}
let pendingForkContext = null;
function showThreadLockBanner(context) {
  pendingForkContext = context;
  const banner = $('#threadLockBanner');
  if (!banner) return;
  const forkBtn = $('#threadLockFork'), dismissBtn = $('#threadLockDismiss');
  if (forkBtn) { forkBtn.disabled = false; forkBtn.textContent = 'Fork & send'; }
  if (dismissBtn) dismissBtn.disabled = false;
  banner.hidden = false;
  syncComposerMenuOffset();
}
function hideThreadLockBanner() {
  pendingForkContext = null;
  const banner = $('#threadLockBanner');
  if (!banner || banner.hidden) return;
  banner.hidden = true;
  syncComposerMenuOffset();
}
async function forkAndContinueLockedThread() {
  if (submittingPrompt || !pendingForkContext || !state.active) return;
  if (!state.connected) {
    toast(t('Connecting to Codex… Please wait.'));
    return;
  }
  const ctx = pendingForkContext;
  const input = $('#prompt');
  const initialPromptValue = input.value;
  const savedAttachments = [...state.composerAttachments];
  const composedInput = composePromptWithAttachments(initialPromptValue, savedAttachments);
  const hasSavedImages = imageAttachmentInputs(savedAttachments).length > 0;
  const ctxAttachments = Array.isArray(ctx.attachments) ? ctx.attachments : [];
  const hasCtxImages = imageAttachmentInputs(ctxAttachments).length > 0;
  const hasInput = Boolean(composedInput || hasSavedImages);
  const usedCtxFallback = !hasInput;
  const text = usedCtxFallback ? (ctx.text || '') : composedInput;
  if (!text && !(usedCtxFallback ? hasCtxImages : hasSavedImages)) { hideThreadLockBanner(); return; }
  const savedMentions = state.composerMentions.length ? [...state.composerMentions] : (Array.isArray(ctx.mentions) ? [...ctx.mentions] : []);
  const originThreadId = state.active.id, originGeneration = activeThreadSyncGeneration;
  const originChanged = () => activeThreadSyncGeneration !== originGeneration || state.active?.id !== originThreadId;
  const forkBtn = $('#threadLockFork'), dismissBtn = $('#threadLockDismiss');
  submittingPrompt = true;
  if (forkBtn) { forkBtn.disabled = true; forkBtn.textContent = 'Forking…'; }
  if (dismissBtn) dismissBtn.disabled = true;
  let optimisticId = null;
  let forkedThreadId = null;
  let postForkGeneration = originGeneration;
  const postForkChanged = () => forkedThreadId
    ? (activeThreadSyncGeneration !== postForkGeneration || state.active?.id !== forkedThreadId)
    : originChanged();
  const chosenModel = state.selectedModel || ctx.model || undefined;
  const chosenEffort = state.modelHasEffortOptions && (state.selectedEffort || ctx.effort) ? (state.selectedEffort || ctx.effort) : undefined;
  const wasPlanMode = state.planMode;
  const savedTurns = Array.isArray(state.active.turns) ? [...state.active.turns] : [];
  const savedTurnWindow = state.turnWindow ? { ...state.turnWindow } : null;
  const savedCwd = state.active.cwd || resolveHomePrefix($('#projectPath').textContent);
  try {
    const forkParams = {
      threadId: originThreadId,
      cwd: savedCwd || null,
      excludeTurns: true,
      ...permissionThreadPolicy(),
    };
    if (chosenModel) forkParams.model = chosenModel;
    const res = await rpc('thread/fork', forkParams);
    if (originChanged()) return;
    if (!res?.thread?.id) throw new Error('Could not fork task');
    const forked = addStartedThread({
      ...res.thread,
      turns: savedTurns,
      projectless: state.active.projectless,
      model: res.thread.model || chosenModel || state.active.model,
      reasoningEffort: res.thread.reasoningEffort || chosenEffort || state.active.reasoningEffort,
      canAcceptDirectInput: true,
    });
    forkedThreadId = forked.id;
    threadNavigationRequestGate.next();
    resetActiveThreadSync();
    postForkGeneration = activeThreadSyncGeneration;
    for (const entry of state.requestCards.values()) entry.card?.remove?.();
    state.requestCards.clear();
    if (savedTurnWindow) {
      state.turnWindow = { ...savedTurnWindow, threadId: forked.id };
    } else {
      clearHistoryControls();
      $('.load-older')?.remove();
      state.turnWindow = null;
    }
    setActiveTurnId('');
    state.active = forked;
    rememberActiveThread(forked.id);
    hideThreadLockBanner();
    if (input.value === initialPromptValue) {
      input.value = '';
      state.composerMentions = [];
      state.composerAttachments = [];
      renderContextTray();
      resizePrompt();
    }
    renderContextUsage();
    renderHeader();
    renderThreads();
    readingHistory = false;
    userScrolledUpOnOpen = false;
    if (wasPlanMode && !skillsCatalog.fetchedAt && state.connected) {
      await waitForSkillsWithTimeout(1500);
      if (postForkChanged()) return;
    }
    const built = buildComposerTurnInput(text, savedMentions, { planMode: wasPlanMode, attachments: usedCtxFallback ? ctxAttachments : savedAttachments });
    const optimistic = {id: 'local-' + Date.now(), type: 'userMessage', content: [...(built.displayText ? [{type: 'text', text: built.displayText}] : []), ...built.imageInputs], claimText: built.claimText};
    optimisticId = optimistic.id;
    upsertItem(optimistic, 'optimistic');
    const turnParams = {threadId: forked.id, input: built.inputItems, cwd: forked.cwd || savedCwd, ...permissionTurnPolicy(forked.cwd || savedCwd)};
    if (chosenModel) turnParams.model = chosenModel;
    if (chosenEffort) turnParams.effort = chosenEffort;
    await rpc('turn/start', turnParams);
    if (postForkChanged()) return;
    clearComposerDraft(originThreadId);
    clearComposerDraft(forked.id);
    if (chosenModel) state.active.model = chosenModel;
    state.active.reasoningEffort = chosenEffort ?? (selectedModel()?.defaultReasoningEffort || null);
    state.modelDirtyForThread = false;
    scheduleActiveThreadSync(0);
    toast(t('Forked task and sent message'));
  } catch (error) {
    if (!postForkChanged()) {
      if (optimisticId) { state.items.get(optimisticId)?.remove(); state.items.delete(optimisticId); }
      if (!input.value.trim() && !state.composerAttachments.length) {
        if (usedCtxFallback) {
          const fallbackAttachments = Array.isArray(ctx.attachments) ? [...ctx.attachments] : [];
          input.value = typeof ctx.rawText === 'string' ? ctx.rawText : (fallbackAttachments.length ? '' : ctx.text);
          state.composerAttachments = fallbackAttachments;
        } else {
          input.value = initialPromptValue;
          state.composerAttachments = savedAttachments;
        }
        state.composerMentions = savedMentions;
        renderContextTray();
        resizePrompt();
      }
      if (forkBtn) { forkBtn.disabled = false; forkBtn.textContent = 'Fork & send'; }
      if (dismissBtn) dismissBtn.disabled = false;
      if (!error?.silentTransportSwitch) toast(t(threadInputErrorMessage(error)) || t('Could not fork task'), 4500);
    }
  } finally {
    submittingPrompt = false;
  }
}
$('#threadLockDismiss')?.addEventListener('click', hideThreadLockBanner);
$('#threadLockFork')?.addEventListener('click', () => { void forkAndContinueLockedThread(); });
const attachmentButton = document.querySelector('[data-composer-control="add"]');
const attachmentInput = $('#composerFileInput');
let attachmentUploadQueue = Promise.resolve();
let pendingAttachmentUploads = 0;
let composerDraftId = 0;
let activeUploadController = null;

function beginComposerDraft() {
  saveComposerDraft();
  composerDraftId++;
  activeUploadController?.abort();
}
function syncAttachmentUploadControls() {
  const uploading = pendingAttachmentUploads > 0;
  attachmentButton.disabled = uploading;
  if(uploading){if(attachmentButton.getAttribute('aria-busy')!=='true')beginPending(attachmentButton)}else endPending(attachmentButton);
  attachmentButton.setAttribute('aria-label',t(uploading?'Uploading attachments…':'Attach files'));
  const stopAvailable = Boolean(activeTurnId()) && !$('#prompt').value.trim();
  $('#sendButton').disabled = uploading && !stopAvailable;
}

attachmentButton.onclick = () => attachmentInput.click();
attachmentInput.onchange = () => {
  const files = [...attachmentInput.files];
  attachmentInput.value = '';
  queueAttachmentUploads(files);
};
$('#prompt').addEventListener('paste', event => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const isImage = file => file?.type.startsWith('image/');
  const images = [...clipboard.files].filter(isImage);
  const files = images.length ? images : [...clipboard.items]
    .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter(isImage);
  if (!files.length) return;
  if (!clipboard.getData('text/plain')) event.preventDefault();
  queueAttachmentUploads(files.map(file => {
    if (file.name) return file;
    const extension = file.type.split('/')[1].split('+')[0].replace(/[^a-z0-9]/gi, '');
    return new File([file], `clipboard-image.${extension || 'png'}`, { type: file.type });
  }));
});
function queueAttachmentUploads(files) {
  if (!files.length) return;
  const draftId = composerDraftId;
  const draftIsCurrent = () => composerDraftId === draftId;
  pendingAttachmentUploads++;
  syncAttachmentUploadControls();
  attachmentUploadQueue = attachmentUploadQueue.then(async () => {
    const controller = new AbortController();
    activeUploadController = controller;
    try { await uploadAttachmentFiles(files, draftIsCurrent, controller.signal); }
    finally { if (activeUploadController === controller) activeUploadController = null; }
  }).finally(() => {
    pendingAttachmentUploads--;
    syncAttachmentUploadControls();
  });
}
async function uploadAttachmentFiles(files, draftIsCurrent, signal) {
  const prompt = $('#prompt');
  for (const file of files) {
    if (!draftIsCurrent()) break;
    try {
      const response = await fetch(withBase(`/api/files/upload?name=${encodeURIComponent(file.name)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
        signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.path) {
        const message = response.status === 404
          ? 'The server does not support uploads. Restart Codex WebUI and reload the page.'
          : `Upload failed (HTTP ${response.status})`;
        throw new Error(result?.error || message);
      }
      if (!draftIsCurrent()) break;
      const isImg = Boolean(file.type?.startsWith('image/') || /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name));
      state.composerAttachments.push({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        path: result.path,
        kind: isImg ? 'image' : 'file',
      });
      renderContextTray();
      resizePrompt();
      scheduleDraftSave();
    } catch (error) {
      if (error?.name === 'AbortError' || !draftIsCurrent()) break;
      toast(`${file.name}: ${error.message}`);
    }
  }
}

const composerForm=$('#composer');
let composerDragDepth=0;
composerForm.addEventListener('dragenter',event=>{if(!event.dataTransfer?.types?.includes('Files'))return;event.preventDefault();composerDragDepth++;composerForm.classList.add('drag-over');composerForm.dataset.dropLabel=t('Drop files to attach')});
composerForm.addEventListener('dragover',event=>{if(!event.dataTransfer?.types?.includes('Files'))return;event.preventDefault()});
composerForm.addEventListener('dragleave',()=>{composerDragDepth=Math.max(0,composerDragDepth-1);if(!composerDragDepth)composerForm.classList.remove('drag-over')});
composerForm.addEventListener('drop',event=>{composerDragDepth=0;composerForm.classList.remove('drag-over');const files=[...(event.dataTransfer?.files||[])];if(!files.length)return;event.preventDefault();queueAttachmentUploads(files)});
const resetComposerDrag=()=>{composerDragDepth=0;composerForm.classList.remove('drag-over')};
addEventListener('dragend',resetComposerDrag);
addEventListener('drop',resetComposerDrag);
async function submitPrompt(event){
  event.preventDefault();
  stopDictation();
  closeComposerAutocomplete();closePermissionMenu();closeModelMenu();
  const input=$('#prompt'),rawText=input.value.trim(),attachments=[...state.composerAttachments],text=composePromptWithAttachments(rawText,attachments),hasContent=Boolean(text||imageAttachmentInputs(attachments).length),turnId=activeTurnId();
  const originThreadId=state.active?.id||null,originGeneration=activeThreadSyncGeneration;
  const originChanged=()=>activeThreadSyncGeneration!==originGeneration||(originThreadId?state.active?.id!==originThreadId:false);
  if(pendingAttachmentUploads&&!(turnId&&!hasContent))return;
  if(!state.connected){
    toast(t('Connecting to Codex… Please wait.'));
    return;
  }
  if(submittingPrompt)return;
  if(turnId&&!hasContent){
    if(state.active){
      submittingPrompt=true;
      try{await rpc('turn/interrupt',{threadId:originThreadId,turnId})}
      catch(error){if(originChanged())return;if(bridgeErrorCode(error)===NO_ACTIVE_TURN){if(activeTurnId()===turnId)setActiveTurnId('');scheduleActiveThreadSync(0)}else if(!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200)}
      finally{submittingPrompt=false}
    }
    return;
  }
  if(!hasContent)return;
  if(!attachments.length){
    const directSlash=findDirectSlashCommand(rawText);
    if(directSlash&&DIRECT_SLASH_COMMANDS.has(directSlash.id)&&(!directSlash.args||directSlash.id==='goal'||directSlash.id==='review')){
      if(executeSlashCommand(directSlash.id,directSlash.args)){
        if(directSlash.id!=='mention'&&directSlash.id!=='new'){
          input.value='';state.composerMentions=[];renderContextTray();resizePrompt();
          clearComposerDraft(originThreadId);
        }
      }
      return;
    }
  }
  submittingPrompt=true;
  readingHistory=false;
  const mentions=[...state.composerMentions];
  const wasPlanMode=state.planMode;
  const restoreInput=()=>{
    if(originChanged())return;
    if(!input.value.trim()&&!state.composerAttachments.length){input.value=rawText;state.composerMentions=mentions;state.composerAttachments=attachments;renderContextTray();resizePrompt()}
  };
  let targetThreadId=originThreadId;
  let optimisticId=null;
  const chosenModel=state.selectedModel||undefined;
  const chosenEffort=state.modelHasEffortOptions&&state.selectedEffort?state.selectedEffort:undefined;
  let clearedInput=false;
  let built=null;
  let sendText=text;
  try{
    if(wasPlanMode&&!skillsCatalog.fetchedAt&&state.connected){
      await waitForSkillsWithTimeout(1500);
      if(originChanged())return;
    }
    built=buildComposerTurnInput(text,mentions,{planMode:wasPlanMode,attachments});
    sendText=built.displayText;
    input.value='';state.composerMentions=[];state.composerAttachments=[];renderContextTray();resizePrompt();
    clearedInput=true;
    if(turnId&&state.active){
      let resumed=false;
      const steer=async(id,forceResume=false)=>{
        if(forceResume||state.active?.canAcceptDirectInput!==true){await resumeActiveThread();resumed=true;if(originChanged())throw createBridgeError('Turn recovery superseded by navigation',NO_ACTIVE_TURN)}
        await rpc('turn/steer',{threadId:originThreadId,expectedTurnId:id,input:built.inputItems});
        clearComposerDraft(originThreadId);
        if(!originChanged()){hideThreadLockBanner();scheduleActiveThreadSync(0)}
      };
      try{await steer(turnId);return}catch(error){
        if(originChanged())return;
        let failure=error;
        if(!resumed&&bridgeErrorCode(error)===THREAD_NOT_FOUND){try{await steer(turnId,true);return}catch(resumeError){failure=resumeError}}
        if(bridgeErrorCode(failure)!==NO_ACTIVE_TURN){
          if(bridgeErrorCode(failure)===THREAD_ACTIVE_WRITER&&originThreadId){
            const qr=await tryQueueLockedThread({threadId:originThreadId,text:sendText,originChanged,hasCustomModelChoice:Boolean(chosenModel&&state.active?.model&&chosenModel!==state.active.model)});
            if(qr.queued){if(built.hasNonTextMeta)toast(t('Desktop queue only sends plain text; skill/plan metadata was skipped'),5200);return}
            restoreInput();
            showThreadLockBanner({threadId:originThreadId,text,rawText,mentions,attachments,model:chosenModel,effort:chosenEffort});
            if(!qr.errorShown){
              if(failure?.silentTransportSwitch)toast(t('Connection interrupted. Check chat before resending.'),5200);
              else toast(t(threadInputErrorMessage(failure)),5200);
            }
            return;
          }
          restoreInput();
          if(failure?.silentTransportSwitch)toast(t('Connection interrupted. Check chat before resending.'),5200);
          else toast(t(threadInputErrorMessage(failure)),5200);
          return
        }
        if(activeTurnId()===turnId)setActiveTurnId('');
        await syncActiveThread();
        if(originChanged())return;
        const refreshed=activeTurnId();
        if(refreshed&&refreshed!==turnId){
          try{await steer(refreshed);return}catch(refreshError){
            if(originChanged())return;
            if(bridgeErrorCode(refreshError)!==NO_ACTIVE_TURN){
              if(bridgeErrorCode(refreshError)===THREAD_ACTIVE_WRITER&&originThreadId){
                const qr=await tryQueueLockedThread({threadId:originThreadId,text:sendText,originChanged,hasCustomModelChoice:Boolean(chosenModel&&state.active?.model&&chosenModel!==state.active.model)});
                if(qr.queued){if(built.hasNonTextMeta)toast(t('Desktop queue only sends plain text; skill/plan metadata was skipped'),5200);return}
                restoreInput();
                showThreadLockBanner({threadId:originThreadId,text,rawText,mentions,attachments,model:chosenModel,effort:chosenEffort});
                if(!qr.errorShown){
                  if(refreshError?.silentTransportSwitch)toast(t('Connection interrupted. Check chat before resending.'),5200);
                  else toast(t(threadInputErrorMessage(refreshError)),5200);
                }
                return;
              }
              restoreInput();
              if(refreshError?.silentTransportSwitch)toast(t('Connection interrupted. Check chat before resending.'),5200);
              else toast(t(threadInputErrorMessage(refreshError)),5200);
              return
            }
            if(activeTurnId()===refreshed)setActiveTurnId('');
          }
        }
      }
    }
    if(originChanged())return;
    if(turnId&&!state.active)setActiveTurnId('');
    if(!state.active){
      const startingProjectless=state.projectless,cwd=resolveHomePrefix($('#projectPath').textContent);
      const startParams={cwd,...permissionThreadPolicy(),sessionStartSource:'startup'};
      if(chosenModel)startParams.model=chosenModel;
      const res=await rpc('thread/start',startParams);
      const optimisticPreview=text.replace(/\s+/g,' ').trim().slice(0,110);
      const created=addStartedThread({...res.thread,preview:res.thread?.preview||optimisticPreview,projectless:startingProjectless,model:res.thread?.model||chosenModel,reasoningEffort:res.thread?.reasoningEffort||chosenEffort,canAcceptDirectInput:true});
      targetThreadId=created.id;
      if(originChanged())return;
      threadNavigationRequestGate.next();
      state.active=created;
      rememberActiveThread(state.active.id);
      renderContextUsage();renderHeader();renderThreads();
      $('#conversation').innerHTML='';
    }else if(state.active.canAcceptDirectInput!==true){
      await resumeActiveThread();
      if(originChanged())return;
    }
    hideThreadLockBanner();
    const optimistic={id:'local-'+Date.now(),type:'userMessage',content:[...(sendText?[{type:'text',text:sendText}]:[]),...built.imageInputs],claimText:built.claimText};
    optimisticId=optimistic.id;
    upsertItem(optimistic,'optimistic');
    const turnParams={threadId:state.active.id,input:built.inputItems,cwd:state.active.cwd,...permissionTurnPolicy(state.active.cwd)};
    if(chosenModel)turnParams.model=chosenModel;
    if(chosenEffort)turnParams.effort=chosenEffort;
    await rpc('turn/start',turnParams);
    clearComposerDraft(originThreadId);
    clearComposerDraft(targetThreadId);
    if(state.active?.id===targetThreadId&&!originChanged()){
      if(chosenModel)state.active.model=chosenModel;
      state.active.reasoningEffort=chosenEffort??(selectedModel()?.defaultReasoningEffort||null);
      state.modelDirtyForThread=false;
    }
  }catch(error){
    if(bridgeErrorCode(error)===THREAD_ACTIVE_WRITER&&originThreadId&&!originChanged()){
      const qr=await tryQueueLockedThread({threadId:originThreadId,text:sendText,optimisticId,originChanged,hasCustomModelChoice:Boolean(chosenModel&&state.active?.model&&chosenModel!==state.active.model)});
      if(qr.queued){if(built?.hasNonTextMeta)toast(t('Desktop queue only sends plain text; skill/plan metadata was skipped'),5200);return}
      if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}
      if(clearedInput)restoreInput();
      showThreadLockBanner({threadId:originThreadId,text,rawText,mentions,attachments,model:chosenModel,effort:chosenEffort});
      if(!qr.errorShown){
        if(error?.silentTransportSwitch)toast(t('Connection interrupted. Check chat before resending.'),5200);
        else toast(t(threadInputErrorMessage(error)),5200);
      }
      return;
    }else{
      if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}
      if(clearedInput)restoreInput();
      if(error?.silentTransportSwitch)toast(t('Connection interrupted. Check chat before resending.'),5200);
      else toast(t(threadInputErrorMessage(error)),5200);
    }
  }finally{
    submittingPrompt=false;
  }
}
function threadSummarySignature(threads){
  const parts=[showingArchived?1:0,threadListState.hasMore?1:0,threadListState.loadingMore?1:0,threadListState.loadError?1:0,threads.length];
  for(const [k,v] of sidebarProjectLimits)parts.push(`${k}=${v}`);
  for(const t of threads)parts.push(`${t.id}|${t.name||''}|${t.updatedAt||''}|${t.recencyAt||''}|${t.status?.type||''}|${t.cwd||''}|${t.sidebarProject?.id||''}|${t.section?.id||''}|${t.section?.name||''}|${t.model||''}|${t.reasoningEffort||''}`);
  return parts.join('\n');
}
function applyThreadSummaries(threads,{replace=false}={}){
  const previousKey=currentSidebarProjectKey();
  const merged=mergeThreadLists(state.threads,threads,{replace});
  const nextSignature=threadSummarySignature(merged),changed=nextSignature!==threadListSignature;
  threadListSignature=nextSignature;
  state.threads=merged;
  const summary=state.active&&merged.find(thread=>thread.id===state.active.id);
  if(summary){
    const {turns,status:previousStatus,model:localModel,reasoningEffort:localEffort}=state.active;
    const summaryHasModel='model' in summary&&summary.model!==undefined;
    const summaryHasEffort='reasoningEffort' in summary&&summary.reasoningEffort!==undefined;
    const modelChanged=summaryHasModel&&(summary.model??null)!==(localModel??null);
    const effortChanged=summaryHasEffort&&(summary.reasoningEffort??null)!==(localEffort??null);
    state.active={...state.active,...summary,sidebarProject:summary.sidebarProject,turns};
    if(state.modelDirtyForThread||(!summaryHasModel&&localModel)){
      state.active.model=localModel;
    }
    if(state.modelDirtyForThread||(!summaryHasEffort&&localEffort!==undefined)){
      state.active.reasoningEffort=localEffort;
    }
    if(!state.modelDirtyForThread&&(modelChanged||effortChanged)){
      syncSelectedModelFromContext();
    }
    if(previousStatus?.type==='notLoaded')void subscribeToLoadedThread(summary);
    if(summary.status?.type==='active')scheduleActiveThreadSync(0);
  }
  if(changed||previousKey!==currentSidebarProjectKey())renderThreads();
}
async function fetchThreadPage(cursor=null){
  const params={limit:THREAD_LIST_PAGE_SIZE,sortKey:'recency_at',sortDirection:'desc'};
  if(showingArchived)params.archived=true;
  if(cursor)params.cursor=cursor;
  if(threadListState.supportsStateDbOnly)params.useStateDbOnly=true;
  try{
    return await rpc('thread/list',params);
  }catch(error){
    if(threadListState.supportsStateDbOnly&&!error?.silentTransportSwitch&&isUnsupportedParamError(error)){
      threadListState.supportsStateDbOnly=false;
      delete params.useStateDbOnly;
      return await rpc('thread/list',params);
    }
    throw error;
  }
}
function mergeStartedThreads(collected){
  const keepStarted=[...threadListState.startedDuringLoad].map(id=>state.threads.find(t=>t.id===id)).filter(Boolean);
  threadListState.startedDuringLoad.clear();
  return keepStarted.length?mergeThreadLists(keepStarted,collected,{replace:true}):collected;
}
async function loadThreadPagesFrom(startCursor,initialCollected,generation,seenCursors){
  let cursor=startCursor,pages=0;
  const collected=[...initialCollected];
  threadListState.loadingMore=Boolean(cursor);
  threadListState.loadError=false;
  let cycleDetected=false;
  while(cursor&&pages<MAX_THREAD_LIST_PAGES){
    if(seenCursors.has(cursor)){cycleDetected=true;cursor=null;break}
    let page;
    try{
      page=await fetchThreadPage(cursor);
    }catch(error){
      if(generation!==threadListState.generation)return;
      threadListState.cursor=cursor;
      threadListState.hasMore=true;
      threadListState.loadingMore=false;
      threadListState.loadError=true;
      threadListState.errorBackoffMs=Math.min(120000,(threadListState.errorBackoffMs||THREAD_LIST_POLL_MS)*2);
      threadListState.nextRetryAt=Date.now()+threadListState.errorBackoffMs;
      applyThreadSummaries(collected,{replace:false});
      if(!error?.silentTransportSwitch)toast(t('Could not load more chats'));
      return;
    }
    if(generation!==threadListState.generation)return;
    // Mark cursor visited only after a successful fetch so transient failures remain retryable.
    seenCursors.add(cursor);
    const rows=Array.isArray(page?.data)?page.data:[];
    collected.push(...rows);
    cursor=page?.nextCursor||null;
    pages++;
    threadListState.cursor=cursor;
    threadListState.hasMore=Boolean(cursor);
  }
  if(generation!==threadListState.generation)return;
  threadListState.cursor=cursor;
  threadListState.hasMore=Boolean(cursor);
  threadListState.loadingMore=false;
  if(!cursor){
    threadListState.loadError=false;
    threadListState.errorBackoffMs=0;
    threadListState.nextRetryAt=0;
    threadListState.fullyLoaded=true;
    threadListState.lastFullRefreshAt=Date.now();
    applyThreadSummaries(mergeStartedThreads(collected),{replace:true});
    if(cycleDetected)console.warn('[codex-webui] stopped thread pagination after duplicate cursor');
  }else{
    // Page cap reached: stop auto-crawling in background polls until user clicks Load more.
    threadListState.loadError=true;
    threadListState.nextRetryAt=Number.MAX_SAFE_INTEGER;
    applyThreadSummaries(collected,{replace:false});
  }
}
async function loadAllThreads({reset=false,onFirstPage=null}={}){
  const generation=++threadListState.generation;
  if(reset){threadListState.startedDuringLoad.clear();threadListState.seenCursors=new Set();threadListState.errorBackoffMs=0;threadListState.nextRetryAt=0}
  threadListState.loadError=false;
  threadListState.loadingMore=false;
  threadListInFlight=true;
  try{
    const first=await fetchThreadPage(null);
    if(generation!==threadListState.generation)return;
    const firstRows=Array.isArray(first?.data)?first.data:[];
    const nextCursor=first?.nextCursor||null;
    threadListState.cursor=nextCursor;
    threadListState.hasMore=Boolean(nextCursor);
    threadListState.loadingMore=Boolean(nextCursor);
    threadListState.fullyLoaded=!nextCursor;
    if(!nextCursor){
      threadListState.lastFullRefreshAt=Date.now();
      threadListState.errorBackoffMs=0;
      threadListState.nextRetryAt=0;
      applyThreadSummaries(mergeStartedThreads(firstRows),{replace:true});
      onFirstPage?.();
      scheduleThreadListRefresh();
      return;
    }
    applyThreadSummaries(firstRows,{replace:false});
    onFirstPage?.();
    const seen=new Set();
    threadListState.seenCursors=seen;
    await loadThreadPagesFrom(nextCursor,firstRows,generation,seen);
    scheduleThreadListRefresh();
  }catch(error){
    if(generation===threadListState.generation){
      threadListState.loadingMore=false;
      threadListState.loadError=true;
    }
    throw error;
  }finally{
    if(generation===threadListState.generation)threadListInFlight=false;
  }
}
async function loadMoreThreads(){
  if(threadListInFlight||!threadListState.cursor)return;
  const generation=threadListState.generation;
  threadListInFlight=true;
  threadListState.loadingMore=true;
  threadListState.loadError=false;
  threadListState.errorBackoffMs=0;
  threadListState.nextRetryAt=0;
  applyThreadSummaries([]);
  try{
    const seen=threadListState.seenCursors||new Set();
    threadListState.seenCursors=seen;
    await loadThreadPagesFrom(threadListState.cursor,state.threads,generation,seen);
  }finally{
    if(generation===threadListState.generation)threadListInFlight=false;
  }
}
function scheduleThreadListRefresh(delay=THREAD_LIST_POLL_MS){
  clearTimeout(threadListTimer);
  threadListTimer=null;
  if(document.visibilityState==='hidden')return;
  threadListTimer=setTimeout(refreshThreadList,delay);
}
async function refreshThreadList(){
  if(document.visibilityState==='hidden')return;
  if(threadListInFlight){scheduleThreadListRefresh(2000);return}
  if(threadListState.loadError&&Date.now()<threadListState.nextRetryAt){scheduleThreadListRefresh();return}
  if(!threadListState.lastFullRefreshAt||Date.now()-threadListState.lastFullRefreshAt>=THREAD_FULL_REFRESH_MS){
    try{await loadAllThreads({reset:false})}catch{scheduleThreadListRefresh(Math.min(60000,THREAD_LIST_POLL_MS*2))}
    return;
  }
  const generation=threadListState.generation;
  threadListInFlight=true;
  try{
    const result=await fetchThreadPage(null);
    if(generation!==threadListState.generation)return;
    const rows=Array.isArray(result?.data)?result.data:[];
    if(!result?.nextCursor){
      threadListState.cursor=null;
      threadListState.hasMore=false;
      threadListState.fullyLoaded=true;
      threadListState.lastFullRefreshAt=Date.now();
      applyThreadSummaries(mergeStartedThreads(rows),{replace:true});
    }else{
      applyThreadSummaries(rows,{replace:false});
      if(!threadListState.fullyLoaded&&threadListState.cursor&&!threadListState.loadError){
        const seen=threadListState.seenCursors||new Set();
        threadListState.seenCursors=seen;
        await loadThreadPagesFrom(threadListState.cursor,state.threads,generation,seen);
      }
    }
  }catch{}finally{
    if(generation===threadListState.generation)threadListInFlight=false;
    scheduleThreadListRefresh();
  }
}
function refreshThreadsSoon(){scheduleThreadListRefresh(1000)}
function resetActiveThreadSync(){finishConversationRead();activeThreadSyncGeneration++;clearTimeout(activeThreadSyncTimer);activeThreadSyncTimer=null;activeThreadSyncSignature='';queuedSyncUntil=0;queuedSyncBaselineTurnId=''}
function scheduleActiveThreadSync(delay=ACTIVE_THREAD_SYNC_IDLE_MS){
  clearTimeout(activeThreadSyncTimer);
  activeThreadSyncTimer=null;
  if(!state.active||document.visibilityState==='hidden')return;
  activeThreadSyncTimer=setTimeout(syncActiveThread,delay);
}
function turnLightSignature(turn){
  if(!turn)return'';
  const items=Array.isArray(turn.items)?turn.items:[];
  const last=items.at(-1);
  const errText=turn.error?formatTurnErrorMessage(turn.error):'';
  const errSig=errText?`${errText.length}:${errText.slice(0,48)}`:'';
  const statusSig=items.map(i=>i?.status||'').join(',');
  const sizeSig=items.reduce((sum,i)=>sum+String(i?.text||'').length+String(i?.aggregatedOutput||'').length,0);
  const mcpSig=last?.type==='mcpToolCall'?`${last.error?1:0}:${last.result?1:0}`:'';
  return `${turn.id}|${turn.status||''}|${errSig}|${items.length}|${statusSig}|${sizeSig}|${last?.id||''}|${last?.changes?.length||0}|${mcpSig}`;
}
async function latestThreadTurn(threadId){try{const live=await rpc('host/thread/live',{threadId});if(live?.active&&live.turn)return live.turn}catch{}try{const result=await rpc('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'full'});return result.data?.[0]||null}catch{const result=await rpc('thread/read',{threadId,includeTurns:true});return result.thread?.turns?.at(-1)||null}}
function activeTurnId(){return $('#sendButton')?.dataset.turnId||''}
function syncComposerSubmitState(){const button=$('#sendButton');if(!button)return;const hasText=Boolean($('#prompt').value.trim()||state.composerAttachments.length),mode=activeTurnId()?(hasText?'steer':'stop'):'send',label=mode==='stop'?'Stop':mode==='steer'?'Steer':'Send message',isEmptySend=mode==='send'&&!hasText;button.dataset.submitMode=mode;button.classList.toggle('stop',mode==='stop');button.classList.toggle('steer',mode==='steer');button.classList.toggle('is-empty',isEmptySend);button.setAttribute('aria-disabled',String(isEmptySend));button.innerHTML=codexIcon(mode==='stop'?'square':'arrowUp');button.title=t(label);button.setAttribute('aria-label',t(label));syncAttachmentUploadControls()}
function syncTurnWorkingIndicator(){
  const root=$('#conversation'),current=root.querySelector('.turn-working');
  const turnId=state.connected?activeTurnId():'';
  const previousTurn=current?.closest('[data-turn-id]');
  if(current&&previousTurn?.dataset.turnId===turnId)return;
  current?.remove();
  if(previousTurn&&!previousTurn.querySelector('.turn-event-stream > *, .turn-final-slot > *, .turn-outcome-slot > *'))previousTurn.remove();
  if(!turnId)return;
  const turn=ensureTurnTimeline(turnId,root);
  const indicator=document.createElement('div');
  indicator.className='turn-working';
  indicator.setAttribute('role','status');
  indicator.innerHTML='<span class="turn-working-spinner" aria-hidden="true"></span><span data-i18n-ui>Working</span>';
  turn.append(indicator);
}
function setActiveTurnId(turnId=''){const button=$('#sendButton');if(!button)return;button.dataset.turnId=turnId||'';syncComposerSubmitState();syncTurnWorkingIndicator()}
function syncTurnRuntime(turn){const active=turn?.status==='inProgress';if(active)setActiveTurnId(turn.id);else if(activeTurnId()===turn?.id)setActiveTurnId('')}
function syncTurnSnapshot(turn,threadId=state.active?.id){if(!turn||!threadId||threadId!==state.active?.id)return false;const root=$('#conversation'),nearBottom=nearConversationBottom(root),turns=state.active.turns||[],index=turns.at(-1)?.id===turn.id?turns.length-1:turns.findIndex(existing=>existing.id===turn.id);if(index<0)turns.push(turn);else turns[index]=turn;state.active.turns=turns;root.querySelectorAll('.conversation-loading').forEach(node=>node.remove());renderTurn(turn,root);syncTurnRuntime(turn);if(nearBottom){readingHistory=false;scrollBottom()}return true}
function syncActiveThread(){if(activeThreadSyncPromise){if(activeThreadSyncPromiseGeneration===activeThreadSyncGeneration)return activeThreadSyncPromise;return activeThreadSyncPromise.then(()=>syncActiveThread())}activeThreadSyncPromiseGeneration=activeThreadSyncGeneration;activeThreadSyncPromise=runActiveThreadSync().finally(()=>{activeThreadSyncPromise=null});return activeThreadSyncPromise}
async function runActiveThreadSync(){if(!state.active||document.visibilityState==='hidden'){scheduleActiveThreadSync();return}const generation=activeThreadSyncGeneration,threadId=state.active.id;const queuePolling=queuedSyncUntil>Date.now();let nextDelay=queuePolling?ACTIVE_THREAD_SYNC_ACTIVE_MS:ACTIVE_THREAD_SYNC_IDLE_MS;try{const turn=await latestThreadTurn(threadId);if(generation!==activeThreadSyncGeneration||threadId!==state.active?.id)return;if(turn){const signature=turnLightSignature(turn);const changed=signature!==activeThreadSyncSignature;if(changed){activeThreadSyncSignature=signature;syncTurnSnapshot(turn,threadId)}const hasPendingQueued=Boolean(document.querySelector('#conversation .user-turn[data-queued="true"]'));const isNewTurnFromQueue=queuePolling&&turn.id!==queuedSyncBaselineTurnId;if(isNewTurnFromQueue&&turn.status!=='inProgress'&&!hasPendingQueued){queuedSyncUntil=0;queuedSyncBaselineTurnId=''}nextDelay=(turn.status==='inProgress'||queuedSyncUntil>Date.now())?ACTIVE_THREAD_SYNC_ACTIVE_MS:ACTIVE_THREAD_SYNC_IDLE_MS}}catch{}finally{if(generation===activeThreadSyncGeneration&&threadId===state.active?.id)scheduleActiveThreadSync(nextDelay)}}
let viewportSyncRaf=0;
function isOverlaySidebarMode(){
  const root=document.documentElement;
  return root.classList.contains('mobile-device')||root.classList.contains('narrow-sidebar');
}
function applyResponsiveSidebarClass(){
  const root=document.documentElement;
  const wasOverlay=isOverlaySidebarMode();
  const isNarrow=!root.classList.contains('mobile-device')&&innerWidth<=640;
  root.classList.toggle('narrow-sidebar',isNarrow);
  const nowOverlay=isOverlaySidebarMode();
  if(wasOverlay!==nowOverlay){
    const toggle=$('#toggleSidebar'),sidebar=$('#sidebar');
    if(nowOverlay){
      document.body.classList.remove('mobile-sidebar-open');
      if(sidebar)sidebar.inert=true;
      toggle?.setAttribute('aria-expanded','false');
    }else{
      document.body.classList.remove('mobile-sidebar-open');
      const collapsed=document.body.classList.contains('desktop-sidebar-collapsed');
      if(sidebar)sidebar.inert=collapsed;
      toggle?.setAttribute('aria-expanded',String(!collapsed));
    }
  }
}
function syncMobileViewport(){
  if(viewportSyncRaf)return;
  const root=document.documentElement;
  const conv=$('#conversation');
  const pinToBottom=Boolean(conv&&!readingHistory&&nearConversationBottom(conv));
  viewportSyncRaf=requestAnimationFrame(()=>{
    viewportSyncRaf=0;
    applyResponsiveSidebarClass();
    const vv=window.visualViewport;
    if(!vv){root.style.removeProperty('--app-vh');syncComposerMenuOffset();if(pinToBottom&&conv&&!readingHistory){conv.scrollTop=conv.scrollHeight;syncScrollBottomButton(false)}return}
    if(root.classList.contains('mobile-device')||innerWidth<=720){
      root.style.setProperty('--app-vh',`${Math.round(vv.height)}px`);
    }else{
      root.style.removeProperty('--app-vh');
    }
    syncComposerMenuOffset();
    if(pinToBottom&&conv&&!readingHistory){
      conv.scrollTop=conv.scrollHeight;
      syncScrollBottomButton(false);
    }else{
      syncScrollBottomButton(false);
    }
  });
}
function syncComposerMenuOffset(){
  const composer=$('#composer'),dock=$('#composerDock');
  const root=document.documentElement;
  if(!composer)return;
  const dockRect=dock?.getBoundingClientRect();
  if(dockRect&&dockRect.height>0){
    root.style.setProperty('--composer-dock-h',`${Math.round(dockRect.height)}px`);
  }
  const rect=composer.getBoundingClientRect();
  if(rect.height>0){
    // Anchor fixed menus against layout viewport innerHeight so iOS Safari keyboard
    // does not push position:fixed menus behind the soft keyboard.
    const topAnchor=dockRect&&dockRect.top<rect.top?dockRect.top:rect.top;
    const bottom=Math.max(12,Math.round(innerHeight-topAnchor+8));
    const vvOffset=window.visualViewport?.offsetTop||0;
    root.style.setProperty('--composer-menu-bottom',`${bottom}px`);
    root.style.setProperty('--composer-top-y',`${Math.round(rect.top-vvOffset)}px`);
    const pickerRect=$('#modelPicker')?.getBoundingClientRect();
    if(pickerRect&&pickerRect.height>0){
      root.style.setProperty('--picker-menu-bottom',`${Math.max(36,Math.round(pickerRect.bottom-rect.top+8))}px`);
    }
  }
}
function resizePrompt(){const e=$('#prompt');e.style.height='auto';e.style.height=Math.min(190,e.scrollHeight)+'px';syncComposerSubmitState();syncComposerMenuOffset()}
function scrollBottom(){
  requestAnimationFrame(()=>{
    const root=$('#conversation');
    if(!readingHistory){root.scrollTop=root.scrollHeight;syncScrollBottomButton(false)}
    else syncScrollBottomButton(true);
  });
}
function scrollOpenedThreadToBottom(){const root=$('#conversation'),generation=activeThreadSyncGeneration,apply=()=>{if(generation===activeThreadSyncGeneration&&!userScrolledUpOnOpen){root.scrollTop=root.scrollHeight;syncScrollBottomButton(false)}};requestAnimationFrame(()=>{apply();requestAnimationFrame(apply)})}
function formatAge(ts){const value=Number(ts);if(!Number.isFinite(value)||value<=0)return'';const s=Math.max(0,Date.now()/1000-value),zh=i18n.locale==='zh-CN';if(s<60)return zh?'刚刚':'now';if(s<3600)return Math.floor(s/60)+(zh?'分钟':'m');if(s<86400)return Math.floor(s/3600)+(zh?'小时':'h');return new Date(value*1000).toLocaleDateString(i18n.locale,{month:'short',day:'numeric'})}
function formatAgeShort(ts){const value=Number(ts);if(!Number.isFinite(value)||value<=0)return'';const s=Math.max(0,Date.now()/1000-value);if(s<60)return i18n.locale==='zh-CN'?'刚刚':'now';if(s<3600)return `${Math.floor(s/60)}m`;if(s<86400)return `${Math.floor(s/3600)}h`;if(s<2592000)return `${Math.floor(s/86400)}d`;return new Date(value*1000).toLocaleDateString(i18n.locale,{month:'numeric',day:'numeric'})}
function escapeHtml(v=''){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function toast(text,duration=2200){
  syncComposerMenuOffset();
  const e=$('#toast');
  e.textContent=text;
  if(typeof e.showPopover==='function'){
    try{if(e.matches(':popover-open'))e.hidePopover();e.showPopover()}catch{}
  }
  e.classList.add('show');
  clearTimeout(toast.t);
  toast.t=setTimeout(()=>{
    e.classList.remove('show');
    if(typeof e.hidePopover==='function'){try{if(e.matches(':popover-open'))e.hidePopover()}catch{}}
  },duration);
}
function syncSummaryPanel(){
  const workspace=state.projectless?t('No project'):($('#projectName').textContent||t('Local workspace'));
  $('#summaryWorkspace').textContent=workspace;
  const branch=state.projectless?'':(state.workspaceContext?.branch||'');
  $('#summaryBranch').textContent=branch||t('No branch');
  const plan=$('#summaryPlan');
  if(plan)plan.textContent=t(state.planMode?'Plan mode is on':'Plan mode is off');
  const src=$('#summarySource');
  if(src){
    const rawSource=state.active?.source;
    const sourceLabel=typeof rawSource==='string'&&rawSource.trim()
      ?(rawSource==='remote'?t('Remote workspace'):rawSource==='cloud'?t('Cloud'):rawSource)
      :t(state.projectless?'Tasks':'Local workspace');
    src.textContent=sourceLabel;
  }
}
function overlayPanelsEnabled(){return matchMedia('(max-width:1200px)').matches}
function setOverlayBackgroundInert(inert){
  $('.topbar').inert=inert;
  $('#sidebar').inert=inert||(isOverlaySidebarMode()&&!document.body.classList.contains('mobile-sidebar-open'));
  const contentInert=inert||document.body.classList.contains('mobile-sidebar-open');
  $('.conversation-shell').inert=contentInert;
  $('.bottom-panel').inert=contentInert||$('.bottom-panel').hidden;
}
function focusPanel(panel,closeButton){if(!overlayPanelsEnabled())return;setOverlayBackgroundInert(true);panel.setAttribute('aria-modal','true');requestAnimationFrame(()=>closeButton.focus())}
function restorePanelFocus(panel,target){panel.setAttribute('aria-modal','false');if(!document.body.classList.contains('side-panel-open')&&!document.body.classList.contains('summary-panel-open'))setOverlayBackgroundInert(false);if(overlayPanelsEnabled()&&target?.isConnected)requestAnimationFrame(()=>target.focus())}
let lastSplitBreakpoint=innerWidth>1200;
function syncOverlayPanelMode(){const overlay=overlayPanelsEnabled(),sideOpen=document.body.classList.contains('side-panel-open'),summaryOpen=document.body.classList.contains('summary-panel-open');setOverlayBackgroundInert(overlay&&(sideOpen||summaryOpen));$('#sidePanel').setAttribute('aria-modal',String(overlay&&sideOpen));$('#summaryPanel').setAttribute('aria-modal',String(overlay&&summaryOpen));if(overlay){const panel=summaryOpen?$('#summaryPanel'):sideOpen?$('#sidePanel'):null,close=summaryOpen?$('#closeSummaryPanel'):sideOpen?$('#closeSidePanel'):null;if(panel&&close&&!panel.contains(document.activeElement))requestAnimationFrame(()=>close.focus())}const splitNow=innerWidth>1200;if(splitNow!==lastSplitBreakpoint){lastSplitBreakpoint=splitNow;renderChanges()}}
function setBrowserStatus(text,tone='ready'){const status=$('#browserStatus');status.dataset.tone=tone;$('#browserStatusText').textContent=text}
function updateBrowserControls(){const current=browserState.history[browserState.index]||'';$('#browserBack').disabled=browserState.index<=0;$('#browserForward').disabled=browserState.index<0||browserState.index>=browserState.history.length-1;$('#browserRefresh').disabled=!current;for(const link of [$('#browserOpenExternal'),$('#browserNoticeExternal')]){link.hidden=!current;if(current)link.href=current}}
function showBrowserNotice(title,description){$('#browserNoticeTitle').textContent=title;$('#browserNoticeDescription').textContent=description;$('#browserNotice').hidden=false;$('#browserLoading').hidden=true;endPending($('#browserFrameShell'));setBrowserStatus(title,'error')}
function finishBrowserLoad(requestId){if(requestId!==browserState.loadRequest)return;clearTimeout(browserState.loadTimer);$('#browserLoading').hidden=true;$('#browserNotice').hidden=true;endPending($('#browserFrameShell'));setBrowserStatus('Loaded. If the page is blank, the site may block embedding.','loaded')}
function navigateBrowser(value,{push=true}={}){const result=normalizeBrowserUrl(value);if(result.error){const frame=$('#browserFrame');frame.hidden=true;frame.removeAttribute('src');showBrowserNotice('Invalid address',result.error);$('#browserUrl').setAttribute('aria-invalid','true');return false}const url=result.url;$('#browserUrl').removeAttribute('aria-invalid');$('#browserUrl').value=url;if(push&&browserState.history[browserState.index]!==url){browserState.history=browserState.history.slice(0,browserState.index+1);browserState.history.push(url);browserState.index=browserState.history.length-1}const requestId=++browserState.loadRequest,frame=$('#browserFrame');clearTimeout(browserState.loadTimer);$('#browserEmpty').hidden=true;$('#browserNotice').hidden=true;$('#browserLoading').hidden=false;frame.hidden=false;frame.setAttribute('sandbox',browserSandboxFor(url,location.href));beginPending($('#browserFrameShell'));setBrowserStatus('Loading page...','loading');updateBrowserControls();frame.onload=()=>finishBrowserLoad(requestId);frame.onerror=()=>requestId===browserState.loadRequest&&showBrowserNotice('Page could not be loaded','The site did not complete the embedded request. Open it externally to continue.');frame.src=url;browserState.loadTimer=setTimeout(()=>{if(requestId===browserState.loadRequest)showBrowserNotice('Page may have blocked embedding','This site did not finish loading in the panel. It may block embedded browsers; you can open it externally instead.')},10000);return true}
function moveBrowserHistory(delta){const next=browserState.index+delta;if(next<0||next>=browserState.history.length)return;if(navigateBrowser(browserState.history[next],{push:false}))browserState.index=next;updateBrowserControls()}
function openBrowserPanel(){const tab=$('#utilityTab');tab.textContent='Browser';tab.dataset.sidePanelTab='browser';tab.hidden=false;setSidePanelOpen(true,false);setSidePanelView('browser','Browser');updateBrowserControls();if(browserState.index<0&&!overlayPanelsEnabled())requestAnimationFrame(()=>$('#browserUrl').focus())}
function setSidePanelView(view,title){const launcher=view==='launcher',review=view==='review',files=view==='files',browser=view==='browser',terminal=view==='terminal',sideTask=view==='side-task';$('#sidePanelLauncher').hidden=!launcher;$('#reviewPanelContent').hidden=!review;$('#browserPanel').hidden=!browser;$('#sideTerminalPanel').hidden=!terminal;$('#sideTaskPanel').hidden=!sideTask;$('#filesPanel').hidden=!files;for(const tab of document.querySelectorAll('.side-panel-tab')){const selected=tab.dataset.sidePanelTab===view;tab.classList.toggle('active',selected);tab.setAttribute('aria-selected',String(selected))}$('#newTab').hidden=false;if(review)$('#reviewTab').hidden=false;if(files||browser||terminal||sideTask)$('#utilityTab').hidden=false;$('#sidePanelTitle').textContent=title||(launcher?'New tab':review?'Review':$('#utilityTab').textContent);renderChanges(review&&reviewPanelDirty);if(files)renderSideFiles(false);if(terminal)requestAnimationFrame(()=>{initializeTerminal(terminalStates.side);fitTerminal(terminalStates.side);terminalStates.side.term?.focus()});if(sideTask)renderSideTasks();if(overlayPanelsEnabled()&&document.body.classList.contains('side-panel-open'))requestAnimationFrame(()=>$('#closeSidePanel').focus())}
function openReviewPanel(review=null,focusPath=''){
  state.activeReview=review||[...state.turnDiffs.values()].at(-1)||state.activeReview;
  reviewPanelDirty=true;
  setSidePanelOpen(true,false);
  setSidePanelView('review','Review');
  if(focusPath){
    requestAnimationFrame(()=>{
      const target=[...document.querySelectorAll('#changeList .review-file')].find(el=>el.dataset.path===focusPath);
      if(!target)return;
      const head=target.querySelector('.review-file-head'),body=target.querySelector('.review-hunks');
      if(head&&body){head.setAttribute('aria-expanded','true');body.hidden=false}
      target.scrollIntoView({block:'start'});
    });
  }
}
let sideFilesRoot;
let sideFilesController;
function showFileTreeStatus(container,message,pending=false){
  const status=document.createElement('div');
  status.className='files-tree-status'+(pending?' inline-pending':'');
  status.setAttribute('role','status');
  status.textContent=t(message);
  container.replaceChildren(status);
}
async function loadFileTreeLevel(container,root,path,signal){
  const finish=beginPending(container);
  showFileTreeStatus(container,'Loading files…',true);
  try{
    const query=new URLSearchParams({workspaceRoot:root,path});
    const response=await fetch(withBase(`/api/folders?${query}`),{signal,cache:'no-store'});
    if(!response.ok)throw new Error('Could not load files');
    const {folders,files=[]}=await response.json();
    if(signal.aborted)return false;
    const entries=document.createDocumentFragment();
    for(const folder of folders){
      const directory=document.createElement('details');
      const summary=document.createElement('summary');
      summary.className='files-tree-row';
      summary.innerHTML=`${codexIcon('chevronRight','files-tree-chevron')}${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
      const children=document.createElement('div');
      children.className='files-tree-children';
      directory.append(summary,children);
      directory.ontoggle=async()=>{
        if(!directory.open||directory.dataset.loaded||signal.aborted)return;
        directory.dataset.loaded='true';
        if(!await loadFileTreeLevel(children,root,folder.path,signal))delete directory.dataset.loaded;
      };
      entries.append(directory);
    }
    for(const file of files){
      const link=document.createElement('a');
      link.className='files-tree-row files-tree-file';
      const url=localDownloadUrl(file.path,root);
      link.href=url;
      link.download=file.name;
      if(/\.(?:png|jpe?g|webp|gif|svg)$/i.test(file.name)){
        link.dataset.imageSrc=url;
        link.dataset.imageTitle=file.name;
        link.dataset.imagePath=file.path;
      }else if(!/\.(?:zip|tar|gz|7z|rar|exe|dll|so|dylib|bin|pdf|docx?|xlsx?|pptx?|mp[34]|mov|avi|wav|flac|woff2?|ttf|otf|sqlite|db|dmg|iso|apk)$/i.test(file.name)){
        link.dataset.filePreview=url;
        link.dataset.fileDownload=file.path;
        if(/\.(?:md|markdown)$/i.test(file.name))link.setAttribute('data-file-markdown','');
      }
      link.innerHTML=`${codexIcon('file')}<span>${escapeHtml(file.name)}</span>`;
      entries.append(link);
    }
    if(entries.childNodes.length)container.replaceChildren(entries);
    else showFileTreeStatus(container,'This folder is empty');
    return true;
  }catch{
    if(!signal.aborted)showFileTreeStatus(container,'Could not load files');
    return false;
  }finally{finish()}
}
function renderSideFiles(force=false){
  if($('#filesPanel').hidden||$('#sidePanel').hidden)return;
  const root=state.active
    ? (state.active.projectless?null:state.active.cwd)
    : (state.projectless?null:state.workspaceContext?.cwd);
  if(!force&&root===sideFilesRoot)return;
  sideFilesRoot=root;
  sideFilesController?.abort();
  const heading=$('#filesPanelRoot'),tree=$('#filesTree');
  heading.hidden=!root;
  heading.textContent=root?shortPath(root):'';
  heading.title=root||'';
  if(!root){showFileTreeStatus(tree,'No project folder for this chat');return}
  sideFilesController=new AbortController();
  loadFileTreeLevel(tree,root,root,sideFilesController.signal);
}
function openUtilityPanel(kind){
  if(kind==='browser'){openBrowserPanel();return}
  const title={terminal:'Terminal','side-task':'Side tasks',files:'Files'}[kind];
  if(!title)return;
  const tab=$('#utilityTab');
  tab.textContent=t(title);
  tab.dataset.sidePanelTab=kind;
  setSidePanelOpen(true,false);
  setSidePanelView(kind,t(title));
}
function setSidePanelOpen(open,reset=true){const panel=$('#sidePanel'),trigger=$('#toggleSidePanel'),wasOpen=!panel.hidden;panel.inert=!open;if(open){closeModelMenu();closePermissionMenu();closeComposerAutocomplete();setMobileSidebarOpen(false);setSummaryPanelOpen(false);if(!wasOpen){sidePanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('side-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true')}if(reset)setSidePanelView('launcher','New tab');if(!wasOpen)focusPanel(panel,$('#closeSidePanel'))}else{panel.hidden=true;document.body.classList.remove('side-panel-open','review-split-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,sidePanelReturnFocus);sidePanelReturnFocus=null}}
function setSummaryPanelOpen(open){const panel=$('#summaryPanel'),trigger=$('#toggleSummaryPanel');panel.inert=!open;if(open){closeModelMenu();closePermissionMenu();closeComposerAutocomplete();setMobileSidebarOpen(false);setSidePanelOpen(false,false);summaryPanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('summary-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true');syncSummaryPanel();focusPanel(panel,$('#closeSummaryPanel'))}else{panel.hidden=true;document.body.classList.remove('summary-panel-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,summaryPanelReturnFocus);summaryPanelReturnFocus=null}}
const imageZoomState={scale:1,x:0,y:0};
function applyImageZoom(animate=false){
  const img=$('#imageViewerImage');
  const resetBtn=$('#imageZoomReset');
  if(resetBtn)resetBtn.textContent=`${Math.round(imageZoomState.scale*100)}%`;
  if(!img)return;
  img.style.transition=animate?'transform .18s ease':'none';
  img.style.transform=imageZoomState.scale===1&&imageZoomState.x===0&&imageZoomState.y===0?'':`translate(${imageZoomState.x}px,${imageZoomState.y}px) scale(${imageZoomState.scale})`;
}
function clampImagePan(){
  const stage=document.querySelector('#imageViewer .image-viewer-stage'),img=$('#imageViewerImage');
  if(!stage||!img||imageZoomState.scale<=1){imageZoomState.x=0;imageZoomState.y=0;return}
  const maxX=Math.max(0,(img.offsetWidth*imageZoomState.scale-stage.clientWidth)/2);
  const maxY=Math.max(0,(img.offsetHeight*imageZoomState.scale-stage.clientHeight)/2);
  imageZoomState.x=Math.max(-maxX,Math.min(maxX,imageZoomState.x));
  imageZoomState.y=Math.max(-maxY,Math.min(maxY,imageZoomState.y));
}
function stepImageZoom(nextScale){
  imageZoomState.scale=Math.max(1,Math.min(5,Math.round(nextScale*100)/100));
  clampImagePan();
  applyImageZoom(true);
}
function resetImageZoom(){imageZoomState.scale=1;imageZoomState.x=0;imageZoomState.y=0;applyImageZoom(false)}
function closeImageViewer(){resetImageZoom();const dialog=$('#imageViewer');if(dialog.open)dialog.close()}
(()=>{
  const stage=document.querySelector('#imageViewer .image-viewer-stage');
  if(!stage)return;
  let pinchStartDist=0,pinchStartScale=1,panStart=null,lastTap=0,lastTapPos=null,dismissDrag=null;
  const dist=touches=>Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY);
  const clampPan=clampImagePan;
  stage.addEventListener('touchstart',e=>{
    if(e.touches.length===2){pinchStartDist=dist(e.touches);pinchStartScale=imageZoomState.scale;panStart=null;dismissDrag=null;lastTap=0;lastTapPos=null;return}
    if(e.touches.length===1){
      const t=e.touches[0],now=performance.now();
      const nearPrev=lastTapPos&&Math.hypot(t.clientX-lastTapPos.x,t.clientY-lastTapPos.y)<40;
      if(now-lastTap<280&&nearPrev){
        lastTap=0;lastTapPos=null;
        if(imageZoomState.scale>1.1){imageZoomState.scale=1;imageZoomState.x=0;imageZoomState.y=0}
        else{imageZoomState.scale=2.5;imageZoomState.x=0;imageZoomState.y=0}
        applyImageZoom(true);
        return;
      }
      lastTap=now;lastTapPos={x:t.clientX,y:t.clientY};
      if(imageZoomState.scale>1.05){panStart={x:t.clientX-imageZoomState.x,y:t.clientY-imageZoomState.y}}
      else{dismissDrag={startY:t.clientY,lastY:t.clientY}}
    }
  },{passive:true});
  stage.addEventListener('touchmove',e=>{
    if(e.touches.length===2&&pinchStartDist>0){
      if(e.cancelable)e.preventDefault();
      imageZoomState.scale=Math.max(1,Math.min(5,pinchStartScale*(dist(e.touches)/pinchStartDist)));
      clampPan();
      applyImageZoom(false);
    }else if(e.touches.length===1&&panStart){
      if(e.cancelable)e.preventDefault();
      const t=e.touches[0];
      imageZoomState.x=t.clientX-panStart.x;
      imageZoomState.y=t.clientY-panStart.y;
      clampPan();
      applyImageZoom(false);
    }else if(e.touches.length===1&&dismissDrag){
      const t=e.touches[0],dy=t.clientY-dismissDrag.startY;
      dismissDrag.lastY=t.clientY;
      if(dy>0){
        if(e.cancelable)e.preventDefault();
        imageZoomState.y=dy;
        applyImageZoom(false);
        stage.style.opacity=String(Math.max(0.35,1-dy/320));
      }else{
        imageZoomState.y=0;
        applyImageZoom(false);
        stage.style.opacity='';
      }
    }
  },{passive:false});
  const endTouch=()=>{
    pinchStartDist=0;panStart=null;
    if(dismissDrag){
      const dy=dismissDrag.lastY-dismissDrag.startY;
      dismissDrag=null;
      stage.style.opacity='';
      if(dy>110){closeImageViewer();return}
      imageZoomState.y=0;applyImageZoom(true);
    }
  };
  stage.addEventListener('touchend',endTouch,{passive:true});
  stage.addEventListener('touchcancel',endTouch,{passive:true});
  stage.addEventListener('wheel',e=>{
    if(e.ctrlKey||imageZoomState.scale>1){
      e.preventDefault();
      stepImageZoom(imageZoomState.scale+(e.deltaY<0?0.25:-0.25));
    }
  },{passive:false});
  $('#imageZoomIn')?.addEventListener('click',()=>stepImageZoom(imageZoomState.scale+0.5));
  $('#imageZoomOut')?.addEventListener('click',()=>stepImageZoom(imageZoomState.scale-0.5));
  $('#imageZoomReset')?.addEventListener('click',resetImageZoom);
})();
function isAllowedImageViewerUrl(raw=''){
  const value=String(raw||'').trim();
  if(!value)return false;
  if(/^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z0-9+/=\s]+$/i.test(value))return true;
  if(/^blob:/i.test(value))return true;
  try{
    const parsed=new URL(value,location.origin);
    return parsed.protocol==='https:'||parsed.protocol==='http:';
  }catch{return false}
}
function openImageViewer(source,title='Image',path=''){
  if(!isAllowedImageViewerUrl(source)){toast(t('Invalid image source'));return}
  resetImageZoom();
  const dialog=$('#imageViewer'),image=$('#imageViewerImage');
  imageViewerReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;
  $('#imageViewerTitle').textContent=title||'Image';
  $('#imageViewerPath').textContent=path||title||'';
  $('#imageViewerError').hidden=true;
  image.hidden=false;
  image.alt=title||'';
  image.src=source;
  $('#imageViewerOriginal').href=source;
  if(!dialog.open)dialog.showModal();
  requestAnimationFrame(()=>$('#closeImageViewer').focus());
}
const MAX_FILE_PREVIEW_BYTES=512*1024;
let filePreviewRequest;
async function readFilePreview(response){
  if(!response.body){const raw=await response.text();const truncated=raw.length>MAX_FILE_PREVIEW_BYTES;return{text:truncated?raw.slice(0,MAX_FILE_PREVIEW_BYTES):raw,truncated}}
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,text='';
  while(true){
    const {value,done}=await reader.read();
    if(done)return {text:text+decoder.decode(),truncated:false};
    const remaining=MAX_FILE_PREVIEW_BYTES-bytes;
    if(value.byteLength>remaining){
      text+=decoder.decode(value.subarray(0,remaining));
      await reader.cancel();
      return {text,truncated:true};
    }
    bytes+=value.byteLength;
    text+=decoder.decode(value,{stream:true});
  }
}
const filePreviewState={text:'',wrap:isCodeWrapEnabled()};
function langFromFilename(name=''){
  const ext=String(name).split('.').pop()?.toLowerCase()||'';
  const map={js:'js',mjs:'js',cjs:'js',jsx:'jsx',ts:'ts',tsx:'tsx',json:'json',py:'py',sh:'bash',bash:'bash',zsh:'zsh',ps1:'powershell',psm1:'powershell',yml:'yaml',yaml:'yaml',toml:'toml',css:'css',scss:'scss',html:'html',htm:'html',xml:'xml',svg:'xml',c:'c',h:'c',cpp:'cpp',cc:'cpp',hpp:'cpp',cs:'csharp',go:'go',rs:'rust',java:'java',kt:'kotlin',swift:'swift',php:'php',sql:'sql',diff:'diff',patch:'patch',rb:'ruby'};
  return map[ext]||'';
}
function showFilePreviewText(container,text,lineStart,lineEnd,filename=''){
  filePreviewState.text=text;
  const pre=document.createElement('pre');
  pre.className='file-preview-text file-preview-numbered'+(filePreviewState.wrap?' wrap':'');
  const lang=langFromFilename(filename);
  const start=lineStart||0,end=Math.max(start,lineEnd||0);
  const rawLines=text.split('\n');
  const highlightedLines=lang?highlightCodeLines(text,lang):null;
  const frag=document.createDocumentFragment();
  let markLine=null;
  for(let i=0;i<rawLines.length;i++){
    const row=document.createElement('span');
    const inRange=start>0&&i+1>=start&&i+1<=end;
    row.className='fp-line'+(inRange?' fp-mark':'');
    const num=document.createElement('span');
    num.className='fp-ln';
    num.textContent=String(i+1);
    const code=document.createElement('span');
    code.className='fp-code';
    if(highlightedLines)code.innerHTML=highlightedLines[i]??'';
    else code.textContent=rawLines[i];
    row.append(num,code);
    if(inRange&&!markLine)markLine=row;
    frag.append(row);
  }
  pre.append(frag);
  container.replaceChildren(pre);
  if(markLine)markLine.scrollIntoView({block:'center'});
}
$('#filePreviewWrap')?.addEventListener('click',()=>{
  filePreviewState.wrap=!filePreviewState.wrap;
  $('#filePreviewWrap').setAttribute('aria-pressed',String(filePreviewState.wrap));
  document.querySelector('#filePreviewContent .file-preview-text')?.classList.toggle('wrap',filePreviewState.wrap);
});
$('#filePreviewCopy')?.addEventListener('click',()=>{
  copyTextWithFallback(filePreviewState.text).then(ok=>toast(t(ok?'Copied':'Copy failed')));
});
async function openFilePreview(link){
  const url=URL.canParse(link.dataset.filePreview,location.origin)?new URL(link.dataset.filePreview,location.origin):null;
  if(!url)return;
  if(url.origin!==location.origin||url.pathname!==withBase('/api/files/download'))return;
  const dialog=$('#filePreview'),status=$('#filePreviewStatus'),content=$('#filePreviewContent');
  const path=link.dataset.fileReference||link.dataset.fileDownload||'';
  const filename=link.getAttribute('download')||path.split(/[\\/]/).at(-1)||t('File preview');
  const lineStart=Number(link.dataset.fileLineStart)||null,lineEnd=Number(link.dataset.fileLineEnd)||null;
  filePreviewRequest?.abort();
  const request=new AbortController();
  filePreviewRequest=request;
  $('#filePreviewTitle').textContent=filename;
  $('#filePreviewPath').textContent=path;
  const download=$('#filePreviewDownload');
  download.href=url.href;
  download.download=filename;
  content.className='';
  content.replaceChildren();
  status.hidden=false;
  status.textContent=t('Loading preview…');
  const finish=beginPending(status);
  if(!dialog.open)dialog.showModal();
  dialog.querySelector('.file-preview-stage').scrollTop=0;
  try{
    const response=await fetch(url,{signal:request.signal,cache:'no-store'});
    if(!response.ok)throw new Error('Preview unavailable');
    const {text,truncated}=await readFilePreview(response);
    if(request.signal.aborted)return;
    status.hidden=!truncated&&Boolean(text);
    status.textContent=t(truncated?'Showing the first 512 KiB. Download for the full file.':'This file is empty');
    const isMd=link.hasAttribute('data-file-markdown')&&!lineStart;
    if($('#filePreviewWrap')){$('#filePreviewWrap').hidden=isMd;$('#filePreviewWrap').setAttribute('aria-pressed',String(filePreviewState.wrap))}
    if($('#filePreviewCopy'))$('#filePreviewCopy').hidden=!text;
    filePreviewState.text=text;
    if(isMd){
      content.className='message-text';
      content.innerHTML=renderFileMarkdown(text);
      for(const anchor of content.querySelectorAll('a[href]')){
        anchor.target='_blank';
        anchor.rel='noopener noreferrer';
      }
    }else showFilePreviewText(content,text,lineStart,lineEnd,filename);
  }catch{
    if(request.signal.aborted)return;
    status.hidden=false;
    status.textContent=t('File preview could not be loaded');
  }finally{finish()}
}
$('#filePreview').addEventListener('click',event=>{if(event.target===event.currentTarget)event.currentTarget.close()});
$('#filePreview').addEventListener('close',()=>{if(!$('#filePreview').open)filePreviewRequest?.abort()});
const terminalEncoder=new TextEncoder();
const terminalTheme=()=>isEffectiveDarkTheme()?{background:'#181818',foreground:'#f2f2f2',cursor:'#f2f2f2',selectionBackground:'#3b4a5a'}:{background:'#ffffff',foreground:'#0d0d0d',cursor:'#0d0d0d',selectionBackground:'#c8dcf4'};
function currentTerminalCwd(){const path=state.active?.cwd||lsGet('codex-webui-project')||state.config.defaultCwd||$('#projectPath').textContent||'.';return resolveHomePrefix(path)}
function terminalIsVisible(terminalState){const host=$(`#${terminalState.hostId}`),panel=$(`#${terminalState.panelId}`);return host&&!host.hidden&&panel&&!panel.hidden}
function fitTerminal(terminalState){const host=$(`#${terminalState.hostId}`);if(!terminalState.fit||!terminalIsVisible(terminalState)||host.clientWidth<1||host.clientHeight<1)return;try{terminalState.fit.fit()}catch{}}
function sendTerminalResize(terminalState){const ws=terminalState.ws,term=terminalState.term;if(ws?.readyState===WebSocket.OPEN&&term)ws.send(JSON.stringify({type:'resize',cols:term.cols,rows:term.rows}))}
function connectTerminal(terminalState){
  if(TERMINAL_DISABLED){const host=$(`#${terminalState.hostId}`);if(host&&host.dataset.connected!=='disabled'){host.dataset.connected='disabled';terminalState.term?.write(`\r\n[${t('Terminal disabled for remote access')}]\r\n`)}return}
  const cwd=currentTerminalCwd();
  if(terminalState.ws&&[WebSocket.OPEN,WebSocket.CONNECTING].includes(terminalState.ws.readyState)){
    if(terminalState.cwd&&terminalState.cwd!==cwd){
      const oldWs=terminalState.ws;
      oldWs.onopen=oldWs.onmessage=oldWs.onerror=oldWs.onclose=null;
      try{oldWs.close()}catch{}
      terminalState.ws=null;
      terminalState.reconnectAttempts=0;
      terminalState.term?.write(`\r\n[${t('Switched terminal directory')}: ${shortPath(cwd)}]\r\n`);
    }else{
      return;
    }
  }
  clearTimeout(terminalState.reconnectTimer);
  const proto=location.protocol==='https:'?'wss:':'ws:',host=$(`#${terminalState.hostId}`);
  terminalState.cwd=cwd;
  const ws=new WebSocket(`${proto}//${location.host}${withBase('/terminal')}?cwd=${encodeURIComponent(cwd)}`);
  terminalState.ws=ws;ws.binaryType='arraybuffer';host.dataset.connected='false';
  ws.onopen=()=>{
    if(terminalState.ws!==ws)return;
    terminalState.reconnectAttempts=0;
    host.dataset.connected='true';
    requestAnimationFrame(()=>{fitTerminal(terminalState);sendTerminalResize(terminalState);terminalState.term?.focus()});
  };
  ws.onmessage=event=>{
    if(terminalState.ws!==ws)return;
    terminalState.writeChain=terminalState.writeChain.then(async()=>{
      const data=event.data instanceof Blob?new Uint8Array(await event.data.arrayBuffer()):event.data instanceof ArrayBuffer?new Uint8Array(event.data):String(event.data);
      terminalState.term?.write(data);
    }).catch(()=>{});
  };
  ws.onerror=()=>ws.close();
  ws.onclose=()=>{
    if(terminalState.ws!==ws)return;
    host.dataset.connected='false';
    terminalState.ws=null;
    if(terminalIsVisible(terminalState)&&terminalState.reconnectAttempts<8){
      const delay=Math.min(30000,1000*Math.pow(2,terminalState.reconnectAttempts));
      terminalState.reconnectAttempts++;
      terminalState.reconnectTimer=setTimeout(()=>connectTerminal(terminalState),delay);
    }
  };
}
async function initializeTerminal(terminalState){
  if(terminalState.term){connectTerminal(terminalState);requestAnimationFrame(()=>fitTerminal(terminalState));return}
  if(terminalState.initializing)return;
  terminalState.initializing=true;
  try{
    const {Terminal,FitAddon}=await ensureTerminalRuntime();
    const host=$(`#${terminalState.hostId}`);
    const term=new Terminal({cursorBlink:!reducedMotion.matches,cursorStyle:'block',fontFamily:'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace',fontSize:12,lineHeight:1.2,scrollback:5000,theme:terminalTheme()});
    const fit=new FitAddon();
    term.loadAddon(fit);term.open(host);
    terminalState.term=term;terminalState.fit=fit;
    term.onData(data=>{const ws=terminalState.ws;if(ws?.readyState===WebSocket.OPEN)ws.send(terminalEncoder.encode(data))});
    term.onResize(()=>sendTerminalResize(terminalState));
    terminalState.resizeObserver=new ResizeObserver(()=>requestAnimationFrame(()=>fitTerminal(terminalState)));
    terminalState.resizeObserver.observe(host);
    connectTerminal(terminalState);
    globalThis.__codexTerminals=terminalStates;
    if(terminalState===terminalStates.bottom)globalThis.__codexTerminal={term,fit,state:terminalState};
  }catch(error){
    const host=$(`#${terminalState.hostId}`);
    if(host)host.textContent=error instanceof Error?error.message:String(error);
  }finally{terminalState.initializing=false}
}
matchMedia('(prefers-color-scheme:dark)').addEventListener('change',()=>{
  const next=terminalTheme();
  for(const ts of Object.values(terminalStates))if(ts.term)ts.term.options.theme=next;
});
function setBottomPanelView(kind='launcher'){const launcher=kind==='launcher',terminal=kind==='terminal',labels={browser:['Browser','globe','Open Browser from the right panel to keep it beside the chat.'],files:['Files','folderOpen','Choose or switch the local project folder available to this WebUI.']};$('#bottomPanelLauncher').hidden=!launcher;$('#terminalHost').hidden=!terminal;$('#bottomPanelUtility').hidden=launcher||terminal;$('#bottomPanelTab').textContent=launcher?'New tab':terminal?'Terminal':labels[kind]?.[0]||'New tab';if(launcher)return;bottomPanelLastView=kind;if(terminal){initializeTerminal(terminalStates.bottom);requestAnimationFrame(()=>{fitTerminal(terminalStates.bottom);terminalStates.bottom.term?.focus()});return}const[title,icon,description]=labels[kind];$('#bottomPanelIcon').innerHTML=codexIcon(icon);$('#bottomPanelUtilityTitle').textContent=title;$('#bottomPanelDescription').textContent=description;const action=$('#bottomPanelAction');action.hidden=kind!=='files';action.textContent='Choose project folder';action.onclick=kind==='files'?openFolderPicker:null}
function setBottomPanelOpen(open){const panel=$('#bottomPanel');panel.inert=!open;panel.hidden=!open;document.body.classList.toggle('bottom-panel-open',open);$('#toggleBottomPanel').setAttribute('aria-pressed',String(open));$('#toggleBottomPanel').setAttribute('aria-expanded',String(open));if(open){closeModelMenu();closePermissionMenu();closeComposerAutocomplete();setBottomPanelView(bottomPanelLastView||'launcher')}requestAnimationFrame(syncComposerMenuOffset)}
function setDesktopSidebarCollapsed(collapsed){
  const toggle=$('#toggleSidebar'),sidebar=$('#sidebar');
  document.body.classList.toggle('desktop-sidebar-collapsed',collapsed);
  if(sidebar)sidebar.inert=collapsed;
  toggle?.setAttribute('aria-expanded',String(!collapsed));
  lsSet('codex-webui-sidebar-collapsed',collapsed?'true':'false');
  if(collapsed){setSidebarSearchOpen(false);setSidebarHelpOpen(false);toggleAccountMenu(false)}
  requestAnimationFrame(()=>{for(const terminalState of Object.values(terminalStates))fitTerminal(terminalState);syncComposerMenuOffset()});
}
function setMobileSidebarOpen(open){
  if(!isOverlaySidebarMode())return;
  const toggle=$('#toggleSidebar'),sidebar=$('#sidebar');
  if(open){closeModelMenu();closePermissionMenu();closeComposerAutocomplete()}
  document.body.classList.toggle('mobile-sidebar-open',open);
  if(sidebar)sidebar.inert=!open;
  toggle.setAttribute('aria-expanded',String(open));
  const panelOpen=document.body.matches('.side-panel-open,.summary-panel-open');
  setOverlayBackgroundInert(overlayPanelsEnabled()&&panelOpen);
  if(!open){
    if($('#sidebar').contains(document.activeElement)||$('#sidebarSearchPanel').contains(document.activeElement))toggle.focus();
    setSidebarSearchOpen(false);
    setSidebarHelpOpen(false);
    toggleAccountMenu(false);
  }
}
applyResponsiveSidebarClass();
if(!isOverlaySidebarMode()){
  const savedCollapsed=lsGet('codex-webui-sidebar-collapsed')==='true';
  document.body.classList.toggle('desktop-sidebar-collapsed',savedCollapsed);
  if($('#sidebar'))$('#sidebar').inert=savedCollapsed;
  $('#toggleSidebar')?.setAttribute('aria-expanded',String(!savedCollapsed));
}else{
  if($('#sidebar'))$('#sidebar').inert=true;
  $('#toggleSidebar')?.setAttribute('aria-expanded','false');
}
$('#toggleSidebar').onclick=()=>{
  if(isOverlaySidebarMode())setMobileSidebarOpen($('#toggleSidebar').getAttribute('aria-expanded')==='false');
  else setDesktopSidebarCollapsed(!document.body.classList.contains('desktop-sidebar-collapsed'));
};
$('#sidebarBackdrop').onclick=()=>setMobileSidebarOpen(false);
$('#mobileSidebarClose')?.addEventListener('click',()=>setMobileSidebarOpen(false));
$('#mobileSidebarCloseBrand')?.addEventListener('click',()=>setMobileSidebarOpen(false));
$('#mobileSidebarSearch')?.addEventListener('click',event=>{event.stopPropagation();setSidebarSearchOpen($('#sidebarSearchPanel').hidden)});
$('#mobileSidebarSettings')?.addEventListener('click',()=>{openSettings('general-settings')});
$('#sheetBackdrop')?.addEventListener('click',()=>{closeModelMenu();closePermissionMenu()});

// Mobile bottom-sheet drag-to-dismiss for model and permission menus.
(() => {
  const bindSheetDrag = (sheetSelector, closeFn) => {
    const sheet = $(sheetSelector);
    if (!sheet) return;
    let drag = null;
    const resetSheet = () => {
      sheet.classList.remove('dragging');
      sheet.style.transform = '';
      const backdrop = $('#sheetBackdrop');
      if (backdrop) backdrop.style.opacity = '';
    };
    sheet.addEventListener('touchstart', event => {
      if (!document.documentElement.classList.contains('mobile-device') && innerWidth > 720) return;
      if (event.touches.length !== 1 || sheet.hidden) { drag = null; return; }
      const touch = event.touches[0];
      const rect = sheet.getBoundingClientRect();
      const nearTop = touch.clientY - rect.top <= 48;
      const scroller = event.target instanceof Element ? event.target.closest('.model-list,.model-menu-list,.permission-options') : null;
      const atTop = sheet.scrollTop <= 0 && (!scroller || scroller.scrollTop <= 0);
      if (!nearTop && !atTop) return;
      drag = { startX: touch.clientX, startY: touch.clientY, lastY: touch.clientY, startTime: performance.now(), active: false, fromHandle: nearTop };
    }, { passive: true });
    sheet.addEventListener('touchmove', event => {
      if (!drag) return;
      if (event.touches.length !== 1) { if (drag.active) resetSheet(); drag = null; return; }
      const touch = event.touches[0];
      const dx = touch.clientX - drag.startX, dy = touch.clientY - drag.startY;
      drag.lastY = touch.clientY;
      if (!drag.active) {
        if (Math.abs(dx) > Math.abs(dy) * 0.9 && Math.abs(dx) > 6) { drag = null; return; }
        if (dy < 8) { if (dy < -8 && !drag.fromHandle) drag = null; return; }
        if (!drag.fromHandle && sheet.scrollTop > 0) { drag = null; return; }
        drag.active = true;
        sheet.classList.add('dragging');
      }
      if (event.cancelable) event.preventDefault();
      const offset = Math.max(0, dy);
      sheet.style.transform = `translateY(${offset}px)`;
      const backdrop = $('#sheetBackdrop');
      if (backdrop && !backdrop.hidden) {
        backdrop.style.opacity = String(Math.max(0.1, 1 - offset / Math.max(240, sheet.offsetHeight)));
      }
    }, { passive: false });
    const endDrag = () => {
      if (!drag) return;
      const current = drag;
      drag = null;
      if (!current.active) return;
      resetSheet();
      const dy = current.lastY - current.startY;
      const velocity = dy / Math.max(16, performance.now() - current.startTime);
      if (dy > 80 || (dy > 24 && velocity > 0.42)) closeFn();
    };
    const cancelDrag = () => {
      if (!drag) return;
      const wasActive = drag.active;
      drag = null;
      if (wasActive) resetSheet();
    };
    sheet.addEventListener('touchend', endDrag, { passive: true });
    sheet.addEventListener('touchcancel', cancelDrag, { passive: true });
  };
  bindSheetDrag('#modelMenu', () => closeModelMenu());
  bindSheetDrag('#permissionMenu', () => closePermissionMenu());
})();

// Keep floating scroll-to-bottom FAB & fixed menu anchors in sync with composer dock height changes.
if (typeof ResizeObserver !== 'undefined' && $('#composerDock')) {
  new ResizeObserver(() => syncComposerMenuOffset()).observe($('#composerDock'));
}
// Keep conversation pinned to bottom when the soft keyboard shrinks #conversation.
if (typeof ResizeObserver !== 'undefined' && $('#conversation')) {
  let prevConvHeight = $('#conversation').clientHeight;
  new ResizeObserver(() => {
    const root = $('#conversation');
    const nextHeight = root.clientHeight;
    const shrank = nextHeight < prevConvHeight;
    prevConvHeight = nextHeight;
    if (shrank && !readingHistory && !userScrolledUpOnOpen) {
      root.scrollTop = root.scrollHeight;
    }
    syncScrollBottomButton(false);
  }).observe($('#conversation'));
}
// When focusing the prompt on mobile while near bottom, keep the latest message visible above the keyboard.
let promptFocusPinTimer = 0;
$('#prompt')?.addEventListener('focus', () => {
  if (!document.documentElement.classList.contains('mobile-device') && innerWidth > 720) return;
  const root = $('#conversation');
  if (!root || readingHistory) return;
  clearTimeout(promptFocusPinTimer);
  promptFocusPinTimer = setTimeout(() => {
    promptFocusPinTimer = 0;
    if (document.activeElement === $('#prompt') && !readingHistory && !userScrolledUpOnOpen) {
      root.scrollTop = root.scrollHeight;
      syncScrollBottomButton(false);
    }
  }, 320);
});
$('#prompt')?.addEventListener('blur', () => {
  clearTimeout(promptFocusPinTimer);
  promptFocusPinTimer = 0;
});

// Mobile sidebar touch-swipe gesture (swipe left to close, swipe right from left edge to open).
(() => {
  let swipe = null;
  const resetSwipe = () => {
    const sidebar = $('#sidebar'), backdrop = $('#sidebarBackdrop');
    sidebar?.classList.remove('dragging');
    backdrop?.classList.remove('dragging');
    if (sidebar) { sidebar.style.transform = ''; sidebar.style.visibility = ''; }
    if (backdrop) { backdrop.style.opacity = ''; backdrop.style.display = ''; backdrop.style.visibility = ''; }
  };
  const canSwipe = () => isOverlaySidebarMode()
    && !document.body.matches('.side-panel-open,.summary-panel-open')
    && $('#passwordGate')?.hidden !== false
    && $('#modelMenu')?.hidden !== false
    && $('#permissionMenu')?.hidden !== false
    && $('#accountMenu')?.hidden !== false
    && $('#sidebarHelpMenu')?.hidden !== false
    && $('#composerAutocomplete')?.hidden !== false
    && !$('#settingsDialog')?.open && !$('#folderDialog')?.open
    && !$('#fullAccessDialog')?.open && !$('#imageViewer')?.open && !$('#filePreview')?.open
    && !$('#infoDialog')?.open && !$('#renameDialog')?.open && !$('#threadActionSheet')?.open;
  const isHorizScrollTarget = target => Boolean(target instanceof Element && target.closest('pre,table,.katex-display,.review-lines,.review-split-lines,.terminal-host,input,textarea,select'));
  document.addEventListener('touchstart', event => {
    if (event.touches.length !== 1 || !canSwipe()) { swipe = null; return; }
    const touch = event.touches[0];
    const open = document.body.classList.contains('mobile-sidebar-open');
    const sidebar = $('#sidebar');
    if (!sidebar) return;
    if (open) {
      if (isHorizScrollTarget(event.target)) { swipe = null; return; }
      swipe = { mode: 'close', startX: touch.clientX, startY: touch.clientY, lastX: touch.clientX, startTime: performance.now(), active: false, width: sidebar.getBoundingClientRect().width || 275 };
    } else if (touch.clientX <= 24 && !isHorizScrollTarget(event.target) && !String(window.getSelection?.() || '').trim()) {
      swipe = { mode: 'open', startX: touch.clientX, startY: touch.clientY, lastX: touch.clientX, startTime: performance.now(), active: false, width: sidebar.getBoundingClientRect().width || 275 };
    } else {
      swipe = null;
    }
  }, { passive: true });
  document.addEventListener('touchmove', event => {
    if (!swipe) return;
    if (event.touches.length !== 1) { if (swipe.active) resetSwipe(); swipe = null; return; }
    const touch = event.touches[0];
    const dx = touch.clientX - swipe.startX, dy = touch.clientY - swipe.startY;
    swipe.lastX = touch.clientX;
    if (!swipe.active) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) > Math.abs(dx) * 0.85) { swipe = null; return; }
      if ((swipe.mode === 'close' && dx > 0) || (swipe.mode === 'open' && dx < 0)) { swipe = null; return; }
      swipe.active = true;
      const sidebar = $('#sidebar'), backdrop = $('#sidebarBackdrop');
      sidebar?.classList.add('dragging');
      backdrop?.classList.add('dragging');
      if (swipe.mode === 'open') {
        if (sidebar) { sidebar.style.visibility = 'visible'; sidebar.style.transform = `translateX(${-swipe.width}px)`; }
        if (backdrop) { backdrop.style.display = 'block'; backdrop.style.visibility = 'visible'; backdrop.style.opacity = '0'; }
      }
    }
    const sidebar = $('#sidebar'), backdrop = $('#sidebarBackdrop');
    if (swipe.mode === 'close') {
      const offset = Math.min(0, Math.max(-swipe.width, dx));
      const ratio = 1 + offset / swipe.width;
      if (sidebar) sidebar.style.transform = `translateX(${offset}px)`;
      if (backdrop) backdrop.style.opacity = String(Math.max(0, Math.min(1, ratio)));
    } else {
      const offset = Math.min(0, Math.max(-swipe.width, -swipe.width + dx));
      const ratio = 1 + offset / swipe.width;
      if (sidebar) sidebar.style.transform = `translateX(${offset}px)`;
      if (backdrop) backdrop.style.opacity = String(Math.max(0, Math.min(1, ratio)));
    }
  }, { passive: true });
  const finishSwipe = () => {
    if (!swipe) return;
    const current = swipe;
    swipe = null;
    if (!current.active) return;
    resetSwipe();
    const dx = current.lastX - current.startX;
    const velocity = dx / Math.max(16, performance.now() - current.startTime);
    if (current.mode === 'close') {
      if (dx < -current.width * 0.28 || (dx < -24 && velocity < -0.35)) setMobileSidebarOpen(false);
    } else {
      if (dx > current.width * 0.25 || (dx > 24 && velocity > 0.35)) setMobileSidebarOpen(true);
    }
  };
  const cancelSwipe = () => {
    if (!swipe) return;
    const wasActive = swipe.active;
    swipe = null;
    if (wasActive) resetSwipe();
  };
  document.addEventListener('touchend', finishSwipe, { passive: true });
  document.addEventListener('touchcancel', cancelSwipe, { passive: true });
})();
function setSidebarSearchOpen(open){const panel=$('#sidebarSearchPanel'),input=$('#threadSearch');panel.hidden=!open;document.querySelector('.app-shell')?.classList.toggle('search-open',open);$('#sidebarSearchButton').setAttribute('aria-expanded',String(open));$('#mobileSidebarSearch')?.setAttribute('aria-expanded',String(open));if(open){if(isOverlaySidebarMode())setMobileSidebarOpen(true);else if(document.body.classList.contains('desktop-sidebar-collapsed'))setDesktopSidebarCollapsed(false);requestAnimationFrame(()=>input.focus());return}if(input.value){input.value='';resetThreadSearch();renderThreads()}}
function resetThreadSearch(){clearTimeout(threadSearchState.timer);threadSearchState.controller?.abort();threadSearchState.controller=null;threadSearchState.query='';threadSearchState.matches=new Map();threadSearchState.loading=false;threadSearchState.error=false}
function scheduleFullTextThreadSearch(){
  const raw=$('#threadSearch').value.trim();
  const q=raw.toLowerCase();
  const minLen=/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(q)?1:2;
  clearTimeout(threadSearchState.timer);
  threadSearchState.controller?.abort();
  threadSearchState.controller=null;
  if(q.length<minLen){threadSearchState.query='';threadSearchState.matches=new Map();threadSearchState.loading=false;threadSearchState.error=false;renderThreads();return}
  threadSearchState.loading=true;
  threadSearchState.error=false;
  renderThreads();
  threadSearchState.timer=setTimeout(async()=>{
    const controller=new AbortController();
    threadSearchState.controller=controller;
    try{
      const resp=await fetch(withBase(`/api/threads/search?q=${encodeURIComponent(raw)}`),{cache:'no-store',signal:controller.signal});
      if(!resp.ok)throw new Error(`HTTP ${resp.status}`);
      const data=await resp.json().catch(()=>({matches:[]}));
      if($('#threadSearch').value.trim().toLowerCase()!==q)return;
      const map=new Map();
      for(const m of Array.isArray(data.matches)?data.matches:[]){if(m?.id)map.set(m.id,m)}
      threadSearchState.query=q;
      threadSearchState.matches=map;
      threadSearchState.loading=false;
      threadSearchState.error=false;
      renderThreads();
    }catch(error){
      if(error?.name==='AbortError')return;
      if($('#threadSearch').value.trim().toLowerCase()!==q)return;
      threadSearchState.query=q;
      threadSearchState.matches=new Map();
      threadSearchState.loading=false;
      threadSearchState.error=true;
      renderThreads();
    }
  },280);
}
let actionSheetThread=null;
let actionSheetView='main';
let sectionMoveInFlight=false;
const sectionLoadRequestGate=createLatestRequestGate();
function setActionSheetView(view='main'){
  actionSheetView=view;
  const main=$('#threadActionMainView'),copy=$('#threadActionCopyView'),sec=$('#threadActionSectionView');
  if(main)main.hidden=view!=='main';
  if(copy)copy.hidden=view!=='copy';
  if(sec)sec.hidden=view!=='section';
  if(view==='section')void loadSectionsIntoSheet();
}
function openThreadActionSheet(thread){
  if(!thread?.id)return;
  actionSheetThread=thread;
  const dialog=$('#threadActionSheet');
  if(!dialog)return;
  const pinned=isThreadPinned(thread);
  const unread=unreadThreadIds.has(thread.id);
  const archived=showingArchived||Boolean(thread.archived);
  $('#threadActionSheetTitle').textContent=titleOf(thread);
  $('#threadActionPinLabel').textContent=t(pinned?'Unpin chat':'Pin chat');
  const unreadLabel=$('#threadActionUnreadLabel'),unreadIcon=$('#threadActionUnreadIcon');
  if(unreadLabel)unreadLabel.textContent=t(unread?'Mark as read':'Mark as unread');
  if(unreadIcon)unreadIcon.innerHTML=fastIcon(unread?'eyeOff':'eye');
  const archiveLabel=$('#threadActionArchiveLabel'),archiveIcon=$('#threadActionArchiveIcon');
  if(archiveLabel)archiveLabel.textContent=t(archived?'Unarchive':'Archive');
  if(archiveIcon)archiveIcon.innerHTML=fastIcon(archived?'archiveRestore':'archive');
  const pinBtn=$('#threadActionPin');
  if(pinBtn)pinBtn.hidden=archived;
  const sectionMenuBtn=$('#threadActionSectionMenu');
  if(sectionMenuBtn)sectionMenuBtn.hidden=archived;
  const copyCwd=$('#threadCopyCwd'),copyMd=$('#threadCopyMarkdown');
  if(copyCwd)copyCwd.hidden=!thread.cwd;
  if(copyMd)copyMd.hidden=state.active?.id!==thread.id;
  setActionSheetView('main');
  if(!dialog.open)dialog.showModal();
}
async function setThreadArchived(thread,archive){
  if(!thread?.id)return;
  try{
    await rpc(archive?'thread/archive':'thread/unarchive',{threadId:thread.id});
    const wasActive=state.active?.id===thread.id;
    threadListState.generation++;
    threadListState.startedDuringLoad.delete(thread.id);
    if(archive){
      pendingThreadApprovals.delete(thread.id);
      clearUnreadThread(thread.id);
      sidebarActiveTurns.delete(thread.id);
    }
    state.threads=state.threads.filter(item=>item.id!==thread.id);
    threadListSignature='';
    if(archive&&wasActive)startNewTask();else renderThreads();
    await loadAllThreads({reset:true}).catch(()=>{});
    toast(t(archive?'Thread archived':'Thread unarchived'));
  }catch(error){
    if(!error?.silentTransportSwitch){
      const base=t(archive?'Could not archive thread':'Could not unarchive thread');
      toast(error?.message?`${base}: ${error.message}`:base,4500);
    }
  }
}
function applyThreadSectionLocal(threadId,sectionObj,{invalidatePoll=true}={}){
  if(invalidatePoll){
    const wasInFlight=threadListInFlight;
    threadListState.generation++;
    threadListState.loadingMore=false;
    threadListInFlight=false;
    if(wasInFlight)scheduleThreadListRefresh();
  }
  if(invalidatePoll&&pinnedThreadIds.delete(threadId))savePinnedThreads();
  const listed=state.threads.find(item=>item.id===threadId);
  if(listed)listed.section=sectionObj||null;
  if(state.active?.id===threadId)state.active.section=sectionObj||null;
  threadListSignature='';
  renderThreads();
}
async function moveThreadToSection(thread,sectionObj){
  if(!thread?.id||sectionMoveInFlight)return;
  sectionMoveInFlight=true;
  const controls=[...document.querySelectorAll('#threadActionSectionView button')];
  for(const btn of controls)btn.disabled=true;
  const sectionId=sectionObj?.id??null;
  try{
    await rpc('thread/section/move',{threadId:thread.id,sectionId});
    applyThreadSectionLocal(thread.id,sectionObj||null);
    $('#threadActionSheet')?.close();
    toast(t(sectionId?'Moved to section':'Removed from section'));
  }catch(error){
    if(!error?.silentTransportSwitch){
      toast(error?.message?`${t('Could not move thread')}: ${error.message}`:t('Could not move thread'),4500);
    }
  }finally{
    sectionMoveInFlight=false;
    for(const btn of controls)if(btn.isConnected)btn.disabled=false;
  }
}
async function loadSectionsIntoSheet(){
  const list=$('#threadActionSectionList'),th=actionSheetThread;
  if(!list||!th)return;
  const reqId=sectionLoadRequestGate.next();
  list.innerHTML=`<div class="action-sheet-empty">${escapeHtml(t('Loading sections…'))}</div>`;
  try{
    const res=await rpc('threadSection/list',{limit:100});
    if(!sectionLoadRequestGate.isCurrent(reqId)||actionSheetThread?.id!==th.id)return;
    const rawSections=Array.isArray(res?.data)?res.data:[];
    const foundPinned=rawSections.find(sec=>String(sec?.name||'').trim().toLowerCase()==='pinned');
    if(foundPinned?.id)pinnedSectionId=foundPinned.id;
    const sections=rawSections.filter(sec=>!isPinnedSection(sec));
    const inCustomSection=Boolean(th.section?.id&&!isPinnedSection(th.section));
    list.replaceChildren();
    if(inCustomSection){
      const removeRow=document.createElement('button');
      removeRow.type='button';
      removeRow.className='action-sheet-row';
      removeRow.innerHTML=`${fastIcon('x')}<span class="action-sheet-label">${escapeHtml(t('Remove from section'))}</span>`;
      removeRow.onclick=()=>void moveThreadToSection(th,null);
      list.append(removeRow);
    }
    if(!sections.length&&!inCustomSection){
      list.innerHTML=`<div class="action-sheet-empty">${escapeHtml(t('No sections yet'))}</div>`;
      return;
    }
    for(const sec of sections){
      const wrap=document.createElement('div');
      wrap.className='section-item-row';
      const row=document.createElement('button');
      row.type='button';
      row.className='action-sheet-row';
      const label=document.createElement('span');
      label.className='action-sheet-label action-sheet-section-name';
      label.setAttribute('data-i18n-ignore','');
      label.textContent=sec.name;
      row.innerHTML=fastIcon('list');
      row.append(label);
      if(th.section?.id===sec.id){
        row.insertAdjacentHTML('beforeend',fastIcon('check','action-sheet-check'));
      }
      row.onclick=()=>void moveThreadToSection(th,sec);
      const actions=document.createElement('div');
      actions.className='section-inline-actions';
      const editBtn=document.createElement('button');
      editBtn.type='button';
      editBtn.className='section-inline-btn';
      editBtn.title=t('Rename section');
      editBtn.setAttribute('aria-label',t('Rename section'));
      editBtn.innerHTML=fastIcon('pencil');
      editBtn.onclick=async e=>{
        e.stopPropagation();
        if(sectionMoveInFlight)return;
        const nextRaw=prompt(t('New section name'),sec.name);
        if(nextRaw===null)return;
        const nextName=String(nextRaw).replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,60);
        if(!nextName||nextName===sec.name)return;
        if(nextName.toLowerCase()==='pinned'){toast(t('Use Pin to manage the Pinned section'));return}
        sectionMoveInFlight=true;
        const controls=[...document.querySelectorAll('#threadActionSectionView button')];
        for(const b of controls)b.disabled=true;
        try{
          await rpc('threadSection/update',{sectionId:sec.id,name:nextName});
          threadListState.generation++;
          for(const item of state.threads)if(item.section?.id===sec.id)item.section={...item.section,name:nextName};
          if(state.active?.section?.id===sec.id)state.active.section={...state.active.section,name:nextName};
          if(th.section?.id===sec.id)th.section={...th.section,name:nextName};
          threadListSignature='';
          renderThreads();
          toast(t('Section updated'));
          if(actionSheetThread?.id===th.id)await loadSectionsIntoSheet();
        }catch(err){
          if(!err?.silentTransportSwitch)toast(`${t('Could not update section')}: ${err.message}`,4500);
        }finally{
          sectionMoveInFlight=false;
          for(const b of controls)if(b.isConnected)b.disabled=false;
        }
      };
      const delBtn=document.createElement('button');
      delBtn.type='button';
      delBtn.className='section-inline-btn is-danger';
      delBtn.title=t('Delete section');
      delBtn.setAttribute('aria-label',t('Delete section'));
      delBtn.innerHTML=fastIcon('trash');
      delBtn.onclick=async e=>{
        e.stopPropagation();
        if(sectionMoveInFlight)return;
        if(!confirm(t('Delete this section? Chats will be ungrouped.')))return;
        sectionMoveInFlight=true;
        const controls=[...document.querySelectorAll('#threadActionSectionView button')];
        for(const b of controls)b.disabled=true;
        try{
          await rpc('threadSection/delete',{sectionId:sec.id});
          threadListState.generation++;
          for(const item of state.threads)if(item.section?.id===sec.id)item.section=null;
          if(state.active?.section?.id===sec.id)state.active.section=null;
          if(th.section?.id===sec.id)th.section=null;
          threadListSignature='';
          renderThreads();
          toast(t('Section deleted'));
          if(actionSheetThread?.id===th.id)await loadSectionsIntoSheet();
        }catch(err){
          if(!err?.silentTransportSwitch)toast(`${t('Could not delete section')}: ${err.message}`,4500);
        }finally{
          sectionMoveInFlight=false;
          for(const b of controls)if(b.isConnected)b.disabled=false;
        }
      };
      actions.append(editBtn,delBtn);
      wrap.append(row,actions);
      list.append(wrap);
    }
  }catch(error){
    if(!sectionLoadRequestGate.isCurrent(reqId))return;
    list.innerHTML=`<div class="action-sheet-empty">${escapeHtml(error?.message||t('Could not load sections'))}</div>`;
  }
}
function openThreadInNewTab(thread){
  if(!thread?.id)return;
  window.open(buildThreadUrl(thread.id),'_blank','noopener,noreferrer');
}
function copyThreadField(value,toastKey){
  if(!value)return;
  copyTextWithFallback(value).then(ok=>toast(t(ok?toastKey:'Copy failed')));
}
async function toggleArchivedChatsView(){
  showingArchived=!showingArchived;
  const btn=$('#toggleArchivedChats');
  if(btn)btn.setAttribute('aria-pressed',String(showingArchived));
  threadListState.generation++;
  threadListState.cursor=null;
  threadListState.hasMore=false;
  threadListState.fullyLoaded=false;
  threadListState.loadError=false;
  state.threads=[];
  threadListSignature='';
  renderThreads();
  await loadAllThreads({reset:true}).catch(()=>{});
}
let renameDialogThread=null;
function openRenameDialog(thread){
  if(!thread?.id)return;
  renameDialogThread=thread;
  const dialog=$('#renameDialog'),input=$('#renameChatInput');
  if(!dialog||!input)return;
  input.value=titleOf(thread);
  if(!dialog.open)dialog.showModal();
  requestAnimationFrame(()=>{input.focus();input.select()});
}
async function renameThread(thread,nextName){
  const clean=String(nextName||'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,110);
  if(!thread?.id||!clean)return;
  try{
    await rpc('thread/name/set',{threadId:thread.id,name:clean});
    if(Object.hasOwn(customThreadTitles,thread.id)){delete customThreadTitles[thread.id];saveCustomThreadTitles()}
    const listed=state.threads.find(x=>x.id===thread.id);
    if(listed)listed.name=clean;
    if(state.active?.id===thread.id){state.active.name=clean;renderHeader()}
    renderThreads();
    toast(t('Renamed chat'));
  }catch(error){
    if(isUnsupportedParamError(error)||/method not found|unknown method|not available/i.test(String(error?.message||''))){
      customThreadTitles[thread.id]=clean;
      saveCustomThreadTitles();
      if(state.active?.id===thread.id)renderHeader();
      renderThreads();
      toast(t('Saved locally only'));
    }else if(!error?.silentTransportSwitch){
      toast(error?.message?`${t('Could not rename chat')}: ${error.message}`:t('Could not rename chat'),4200);
    }
  }
}
let forkingThread=false;
async function forkThreadToNewChat(thread,{lastTurnId='',button=null}={}){
  if(!thread?.id||forkingThread)return null;
  if(lastTurnId&&(lastTurnId==='optimistic'||activeTurnId()===lastTurnId)){
    toast(t('Cannot fork an in-progress turn'));
    return null;
  }
  forkingThread=true;
  const navToken=threadNavigationRequestGate.next();
  if(button){button.disabled=true;button.setAttribute('aria-busy','true')}
  try{
    const isCurrent=state.active?.id===thread.id;
    const forkParams={
      threadId:thread.id,
      excludeTurns:true,
      ...permissionThreadPolicy(),
    };
    if(thread.cwd)forkParams.cwd=thread.cwd;
    if(lastTurnId)forkParams.lastTurnId=lastTurnId;
    if(isCurrent&&state.selectedModel)forkParams.model=state.selectedModel;
    const res=await rpc('thread/fork',forkParams);
    if(!res?.thread?.id)throw new Error('Could not fork task');
    const forked=addStartedThread({
      ...res.thread,
      projectless:thread.projectless,
      model:res.thread.model||res.model||(isCurrent?state.selectedModel:thread.model)||thread.model,
      reasoningEffort:res.thread.reasoningEffort||res.reasoningEffort||thread.reasoningEffort,
      canAcceptDirectInput:true,
    });
    renderThreads();
    if(threadNavigationRequestGate.isCurrent(navToken)){
      await openThread(forked.id,forked);
      if(!overlayPanelsEnabled())$('#prompt')?.focus({preventScroll:true});
    }
    toast(t('Forked into new chat'));
    return forked;
  }catch(error){
    if(!error?.silentTransportSwitch){
      toast(t(threadInputErrorMessage(error))||t('Could not fork task'),4500);
    }
    return null;
  }finally{
    forkingThread=false;
    if(button?.isConnected){button.disabled=false;button.removeAttribute('aria-busy')}
  }
}
$('#toggleArchivedChats')?.addEventListener('click',()=>{void toggleArchivedChatsView()});
$('#threadActionPin')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)void togglePinnedThread(th)});
$('#threadActionRename')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)openRenameDialog(th)});
$('#threadActionCopyMenu')?.addEventListener('click',()=>setActionSheetView('copy'));
$('#threadActionUnread')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)toggleUnreadThread(th.id)});
$('#threadActionSectionMenu')?.addEventListener('click',()=>setActionSheetView('section'));
$('#threadActionFork')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)void forkThreadToNewChat(th)});
$('#threadActionOpenNewTab')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)openThreadInNewTab(th)});
$('#threadActionArchive')?.addEventListener('click',()=>{const th=actionSheetThread;const archive=!(showingArchived||Boolean(th?.archived));$('#threadActionSheet')?.close();if(th)void setThreadArchived(th,archive)});
$('#threadActionDelete')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)void deleteThread(th)});
for(const backBtn of document.querySelectorAll('[data-action-sheet-back]'))backBtn.addEventListener('click',()=>setActionSheetView('main'));
$('#threadCopyTitle')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)copyThreadField(titleOf(th),'Copied title')});
$('#threadCopyLink')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)copyThreadField(buildThreadUrl(th.id),'Copied link')});
$('#threadCopyId')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th)copyThreadField(th.id,'Copied chat ID')});
$('#threadCopyCwd')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th?.cwd)copyThreadField(th.cwd,'Copied working directory')});
$('#threadCopyMarkdown')?.addEventListener('click',()=>{const th=actionSheetThread;$('#threadActionSheet')?.close();if(th&&state.active?.id===th.id)copyConversationAsMarkdown()});
$('#threadSectionCreateForm')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const th=actionSheetThread,inp=$('#threadSectionNewInput'),btn=$('#threadSectionCreateBtn');
  const name=String(inp?.value||'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,60);
  if(!th||!name||sectionMoveInFlight)return;
  if(name.toLowerCase()==='pinned'){toast(t('Use Pin to manage the Pinned section'));return}
  sectionMoveInFlight=true;
  if(btn)btn.disabled=true;
  try{
    const created=await rpc('threadSection/create',{name});
    const sec=created?.section||created;
    if(!sec?.id)throw new Error('Could not create section');
    if(inp)inp.value='';
    await rpc('thread/section/move',{threadId:th.id,sectionId:sec.id});
    applyThreadSectionLocal(th.id,sec);
    $('#threadActionSheet')?.close();
    toast(t('Moved to section'));
  }catch(error){
    if(!error?.silentTransportSwitch){
      toast(error?.message?`${t('Could not create section')}: ${error.message}`:t('Could not create section'),4500);
    }
  }finally{
    sectionMoveInFlight=false;
    if(btn)btn.disabled=false;
  }
});
$('#threadActionSheet')?.addEventListener('keydown',event=>{
  if(actionSheetView!=='main'||event.metaKey||event.ctrlKey||event.altKey)return;
  if(event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable]'))return;
  const key=event.key.toLowerCase();
  const map={p:'#threadActionPin',r:'#threadActionRename',u:'#threadActionUnread',w:'#threadActionOpenNewTab',a:'#threadActionArchive'};
  const sel=map[key];
  const el=sel?document.querySelector(sel):null;
  if(el&&!el.hidden){event.preventDefault();el.click()}
});
$('#threadActionSheet')?.addEventListener('close',()=>{
  sectionLoadRequestGate.next();
  actionSheetThread=null;
  actionSheetView='main';
  const inp=$('#threadSectionNewInput');if(inp)inp.value='';
});
$('#infoDialog')?.addEventListener('close',()=>{infoDialogMode='';infoDialogRequestGate.next()});
$('#renameChatCancel')?.addEventListener('click',()=>$('#renameDialog')?.close('cancel'));
$('#renameDialog')?.addEventListener('close',()=>{
  const dialog=$('#renameDialog'),ret=dialog.returnValue;
  dialog.returnValue='';
  const th=renameDialogThread;renameDialogThread=null;
  if(ret==='save'&&th)void renameThread(th,$('#renameChatInput').value);
});
document.querySelector('.sidebar-scroll')?.addEventListener('scroll',clearActiveLongPress,{passive:true});
// Fallback light-dismiss for browsers lacking <dialog closedby="any"> (e.g. older Safari).
if(!('closedBy' in HTMLDialogElement.prototype)){
  const outside=(e,dlg)=>{const r=dlg.getBoundingClientRect();return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom};
  for(const dlg of document.querySelectorAll('dialog[closedby="any"]')){
    let pressedOutside=false;
    dlg.addEventListener('pointerdown',e=>{pressedOutside=Boolean(dlg.open&&e.isPrimary&&e.button===0&&outside(e,dlg))});
    dlg.addEventListener('pointercancel',()=>{pressedOutside=false});
    dlg.addEventListener('pointerup',e=>{
      const was=pressedOutside;pressedOutside=false;
      if(was&&dlg.open&&e.isPrimary&&outside(e,dlg))dlg.close();
    });
  }
}
const SpeechRecognitionCtor=window.SpeechRecognition||window.webkitSpeechRecognition||null;
document.documentElement.classList.toggle('supports-dictation',Boolean(SpeechRecognitionCtor));
let activeRecognition=null,dictationBaseText='';
function stopDictation(){
  const rec=activeRecognition;
  if(!rec)return;
  activeRecognition=null;
  syncDictationButton();
  try{rec.stop()}catch{}
}
function syncDictationButton(){
  const btn=document.querySelector('[data-composer-control="dictation"]');
  if(!btn)return;
  if(!SpeechRecognitionCtor){btn.hidden=true;return}
  btn.hidden=false;
  const listening=Boolean(activeRecognition);
  btn.classList.toggle('listening',listening);
  btn.setAttribute('aria-pressed',String(listening));
  const label=t(listening?'Stop listening':'Start dictation');
  btn.title=label;
  btn.setAttribute('aria-label',label);
}
function toggleDictation(){
  if(!SpeechRecognitionCtor){toast(t('Voice input is not supported in this browser'));return}
  if(activeRecognition){stopDictation();return}
  const input=$('#prompt');
  dictationBaseText=input.value;
  const rec=new SpeechRecognitionCtor();
  rec.lang=i18n.locale==='zh-CN'?'zh-CN':'en-US';
  rec.interimResults=true;
  rec.continuous=false;
  activeRecognition=rec;
  syncDictationButton();
  rec.onresult=event=>{
    if(activeRecognition!==rec)return;
    let transcript='';
    for(let i=0;i<event.results.length;i++)transcript+=event.results[i][0]?.transcript||'';
    const sep=dictationBaseText&&!/\s$/.test(dictationBaseText)&&transcript?' ':'';
    input.value=dictationBaseText+sep+transcript;
    resizePrompt();
    scheduleDraftSave();
  };
  rec.onerror=event=>{
    if(activeRecognition!==rec)return;
    activeRecognition=null;
    syncDictationButton();
    if(event?.error!=='aborted')toast(t('Voice input error'));
  };
  rec.onend=()=>{if(activeRecognition===rec){activeRecognition=null;syncDictationButton()}};
  try{rec.start();toast(t('Listening…'),1800)}catch{activeRecognition=null;syncDictationButton();toast(t('Voice input error'))}
}
syncDictationButton();
function setSidebarHelpOpen(open){$('#sidebarHelpMenu').hidden=!open;$('#sidebarHelpButton').setAttribute('aria-expanded',String(open))}

$('#newTab').onclick=()=>setSidePanelView('launcher','New tab');$('#reviewTab').onclick=()=>openReviewPanel(state.activeReview);$('#utilityTab').onclick=()=>setSidePanelView($('#utilityTab').dataset.sidePanelTab,$('#utilityTab').textContent);$('#openSidePanelTab').onclick=()=>setSidePanelView('launcher','New tab');for(const action of document.querySelectorAll('[data-side-panel-action]'))action.onclick=()=>action.dataset.sidePanelAction==='review'?openReviewPanel():openUtilityPanel(action.dataset.sidePanelAction);$('#browserAddressForm').onsubmit=event=>{event.preventDefault();navigateBrowser($('#browserUrl').value)};$('#browserBack').onclick=()=>moveBrowserHistory(-1);$('#browserForward').onclick=()=>moveBrowserHistory(1);$('#browserRefresh').onclick=()=>browserState.index>=0&&navigateBrowser(browserState.history[browserState.index],{push:false});$('#bottomPanelTab').onclick=()=>setBottomPanelView();for(const action of document.querySelectorAll('[data-bottom-panel-action]'))action.onclick=()=>setBottomPanelView(action.dataset.bottomPanelAction);$('#reviewMode').onclick=()=>{reviewPreferences.mode=reviewPreferences.mode==='unified'?'split':'unified';saveReviewPreferences();renderChanges()};$('#reviewWrap').onclick=()=>{reviewPreferences.wrap=!reviewPreferences.wrap;saveReviewPreferences();renderChanges()};$('#reviewExpand').onclick=()=>{reviewPreferences.expanded=!reviewPreferences.expanded;saveReviewPreferences();renderChanges()};$('#reviewPatch').onclick=applyActiveReviewPatch;$('#composer').addEventListener('submit',submitPrompt);$('#prompt').addEventListener('input',handlePromptInput);$('#prompt').addEventListener('click',updateComposerAutocomplete);$('#prompt').addEventListener('keyup',e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key))updateComposerAutocomplete()});$('#prompt').addEventListener('keydown',handlePromptKeydown);$('#threadSearch').addEventListener('input',()=>{scheduleFullTextThreadSearch();document.querySelector('.sidebar-scroll')?.scrollTo({top:0})});$('#modelButton').addEventListener('click',toggleModelMenu);$('#modeButton').onclick=togglePermissionMenu;$('#confirmFullAccess').onclick=()=>{const action=pendingFullAccessAction;$('#fullAccessDialog').close();if(action==='enable')setPermissionVisibility('fullAccess',true);else setPermissionMode('full-access');pendingFullAccessAction='select'};$('#fullAccessDialog').addEventListener('close',()=>{pendingFullAccessAction='select';syncPermissionSettings()});document.querySelector('[data-composer-control="dictation"]').onclick=toggleDictation;$('#newTask').onclick=startNewTask;$('#projectButton').onclick=openFolderPicker;$('#composerProjectButton').onclick=openFolderPicker;$('#projectlessOption').onclick=useProjectless;$('#accountButton').onclick=e=>{e.stopPropagation();if(state.account?.type==='chatgpt')toggleAccountMenu();else openSettings('general')};$('#folderGo').onclick=()=>loadFolders($('#folderPathInput').value);$('#folderPathInput').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();loadFolders(e.currentTarget.value)}};$('#folderUp').onclick=()=>folderBrowse.parent&&loadFolders(folderBrowse.parent);$('#folderConfirm').onclick=useSelectedFolder;$('#toggleSummaryPanel').onclick=()=>setSummaryPanelOpen($('#summaryPanel').hidden);$('#closeImageViewer').onclick=closeImageViewer;$('#imageViewerImage').onload=()=>{$('#imageViewerImage').hidden=false;$('#imageViewerError').hidden=true};$('#imageViewerImage').onerror=()=>{$('#imageViewerImage').hidden=true;$('#imageViewerError').hidden=false};$('#imageViewer').addEventListener('click',event=>{if(event.target===event.currentTarget)closeImageViewer()});$('#imageViewer').addEventListener('close',()=>{const image=$('#imageViewerImage');image.removeAttribute('src');if(imageViewerReturnFocus?.isConnected)imageViewerReturnFocus.focus();imageViewerReturnFocus=null});
$('#productModeButton').onclick=()=>toast('Codex WebUI v0.2.0');$('#sidebarSearchButton').onclick=event=>{event.stopPropagation();setSidebarSearchOpen($('#sidebarSearchPanel').hidden)};$('#sidebarSearchClose').onclick=()=>setSidebarSearchOpen(false);$('#sidebarHelpButton').onclick=event=>{event.stopPropagation();setSidebarHelpOpen($('#sidebarHelpMenu').hidden)};$('#sidebarHelpSettings').onclick=()=>{setSidebarHelpOpen(false);openSettings('general-settings')};$('#sidebarHelpShortcuts').onclick=()=>{setSidebarHelpOpen(false);openSettings('keyboard-shortcuts')};$('#accountSettings').onclick=()=>openSettings('general-settings');$('#accountProfile').onclick=()=>openSettings('profile');$('#accountUsage').onclick=()=>{openSettings('profile');void loadAccountUsage();requestAnimationFrame(()=>$('#settingsAccountUsage')?.scrollIntoView({block:'nearest'}))};$('#accountShortcuts').onclick=()=>openSettings('keyboard-shortcuts');for(const button of document.querySelectorAll('[data-settings-page]'))button.onclick=()=>{
  const dialog=$('#settingsDialog'),mobile=matchMedia('(max-width:480px)').matches;
  if(mobile)dialog.dataset.mobilePage='true';
  setSettingsPage(button.dataset.settingsPage);
  if(mobile)dialog.querySelector('[data-settings-content]:not([hidden]) .settings-mobile-back')?.focus({preventScroll:true});
};$('#settingsAutoReviewToggle').onchange=event=>setPermissionVisibility('autoReview',event.currentTarget.checked);$('#settingsTaskNotifyToggle').onchange=event=>setTaskNotifyEnabled(event.currentTarget.checked);$('#settingsFullAccessToggle').onchange=event=>{if(!event.currentTarget.checked){setPermissionVisibility('fullAccess',false);return}event.currentTarget.checked=false;pendingFullAccessAction='enable';const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal()};$('#accountLogout').onclick=async()=>{if(!confirm(t('Log out?')))return;try{await rpc('account/logout');toggleAccountMenu(false);await loadAccount(true)}catch(error){toast(error.message)}};$('#settingsDialog').addEventListener('cancel',event=>{event.preventDefault();closeSettings()});
$('#languageSelect').value=i18n.preference;
$('#languageSelect').onchange=event=>i18n.setPreference(event.currentTarget.value);
const themeSelectEl=$('#themeSelect');
if(themeSelectEl){
  themeSelectEl.value=getThemePreference();
  themeSelectEl.onchange=event=>applyThemePreference(event.currentTarget.value,{persist:true});
}
function refreshLocalizedRuntime(){
  stopDictation();
  $('#languageSelect').value=i18n.preference;
  if($('#themeSelect'))$('#themeSelect').value=getThemePreference();
  if($('#browserUrl'))$('#browserUrl').placeholder=t('Enter URL');
  for(const btn of document.querySelectorAll('[data-copy-code],[data-copy-message]')){
    if(!btn.dataset.copied){
      const label=btn.querySelector('span:not(.icon-slot)');
      if(label)label.textContent=t('Copy');else btn.textContent=t('Copy');
      btn.setAttribute('aria-label',t('Copy'));
    }
  }
  for(const btn of document.querySelectorAll('[data-reuse-prompt]')){
    const label=btn.querySelector('span:not(.icon-slot)');
    if(label)label.textContent=t('Reuse prompt');else btn.textContent=t('Reuse prompt');
    btn.setAttribute('aria-label',t('Reuse prompt'));
  }
  for(const btn of document.querySelectorAll('[data-fork-turn]')){
    const label=btn.querySelector('span:not(.icon-slot)');
    if(label)label.textContent=t('Fork');else btn.textContent=t('Fork');
    btn.title=t('Fork into new chat');
    btn.setAttribute('aria-label',t('Fork into new chat'));
  }
  for(const btn of document.querySelectorAll('[data-wrap-code]')){
    btn.setAttribute('aria-pressed',String(isCodeWrapEnabled()));
    btn.title=t('Wrap lines');btn.setAttribute('aria-label',t('Wrap lines'));
  }
  for(const el of document.querySelectorAll('.context-compaction-notice > span:last-child'))el.textContent=t('Context automatically compacted');
  for(const el of document.querySelectorAll('.turn-outcome-notice.is-interrupted .turn-outcome-copy'))el.textContent=t('Interrupted');
  for(const el of document.querySelectorAll('.turn-outcome-retry span'))el.textContent=t('Retry');
  for(const btn of document.querySelectorAll('.command-shell-copy')){if(!btn.dataset.copied)btn.textContent=t('Copy output')}
  syncAllTurnEditedFilesCards();
  syncDictationButton();
  renderComposerTelemetry();
  refreshMessageMetaAll();
  if(conversationView==='trace')renderTraceView();
  if(!state.active)$('#threadTitle').textContent=t('New task');
  if(!folderBrowse.selected)$('#folderSelection').textContent=t('No folder selected');
  if(state.account)renderAccount(state.account);else for(const id of ['accountName','accountMenuName','settingsAccountName'])$(`#${id}`).textContent=t('Settings');
  syncPermissionControl();syncModelLabel();refreshComposerPlaceholder();renderContextUsage();renderChanges();renderThreads();renderSideTasks();
  syncComposerSubmitState();
  if(!$('#modelMenu').hidden)modelMenuView==='models'?renderModelSubmenu():renderModelMenuMain();
  if($('#settingsDialog').open){const current=document.querySelector('[data-settings-page].active')?.dataset.settingsPage||settingsRoutePage()||'general-settings';setSettingsPage(current,{updateRoute:false});filterSettingsNavigation($('#settingsSearch').value)}
}
i18n.subscribe(refreshLocalizedRuntime);
i18n.subscribe(renderAccountUsage);
refreshLocalizedRuntime();
const copyButtonTimers=new WeakMap();
function legacyCopyText(text){
  const previousFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const skipRefocus=previousFocus===($('#prompt'));
  const field=document.createElement('textarea');
  field.value=text;
  field.setAttribute('readonly','');
  field.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;font-size:16px;opacity:0;pointer-events:none';
  document.body.append(field);
  field.focus({preventScroll:true});
  field.select();
  try{field.setSelectionRange(0,text.length)}catch{}
  try{return document.execCommand('copy')}
  catch{return false}
  finally{field.remove();if(previousFocus&&!skipRefocus&&previousFocus.isConnected)previousFocus.focus({preventScroll:true})}
}
async function copyTextWithFallback(text){
  if(navigator.clipboard?.writeText){
    try{await navigator.clipboard.writeText(text);return true}catch{}
  }
  return legacyCopyText(text);
}
for(const tab of document.querySelectorAll('#conversationViewTabs [data-conv-view]'))tab.addEventListener('click',()=>setConversationView(tab.dataset.convView));
document.addEventListener('error',event=>{
  const img=event.target;
  if(!(img instanceof HTMLImageElement)||!img.classList.contains('message-image'))return;
  const btn=img.closest('.message-image-button');
  if(!btn)return;
  const fallback=document.createElement('span');
  fallback.className='message-image-unavailable';
  if(btn.dataset.imagePath)fallback.dataset.imagePath=btn.dataset.imagePath;
  if(btn.dataset.imageTitle)fallback.dataset.imageTitle=btn.dataset.imageTitle;
  const label=(img.alt||btn.dataset.imageTitle||'').trim();
  fallback.textContent=label?`${t('Image unavailable')}: ${label}`:t('Image unavailable');
  btn.replaceWith(fallback);
},true);
$('#toggleSidePanel').onclick=()=>setSidePanelOpen($('#sidePanel').hidden);$('#toggleBottomPanel').onclick=()=>setBottomPanelOpen($('#bottomPanel').hidden);$('#closeBottomPanel').onclick=()=>setBottomPanelOpen(false);$('#closeSidePanel').onclick=()=>setSidePanelOpen(false);$('#closeSummaryPanel').onclick=()=>setSummaryPanelOpen(false);$('#copyConversationMd')?.addEventListener('click',copyConversationAsMarkdown);document.addEventListener('click',event=>{
  const target=event.target instanceof Element?event.target:null;
  const wrapBtn=target?.closest('[data-wrap-code]');
  if(wrapBtn){
    applyCodeWrapPreference(!isCodeWrapEnabled(),{persist:true});
    return;
  }
  const copyBtn=target?.closest('[data-copy-code]');
  if(copyBtn){
    const code=copyBtn.closest('pre')?.querySelector('code')?.textContent||'';
    copyTextWithFallback(code).then(ok=>{
      clearTimeout(copyButtonTimers.get(copyBtn));
      copyBtn.dataset.copied=ok?'true':'false';
      copyBtn.textContent=t(ok?'Copied':'Copy failed');
      copyButtonTimers.set(copyBtn,setTimeout(()=>{
        if(!copyBtn.isConnected)return;
        delete copyBtn.dataset.copied;
        copyBtn.textContent=t('Copy');
      },1600));
    });
    return;
  }
  const copyMsgBtn=target?.closest('[data-copy-message]');
  if(copyMsgBtn){
    const msgWrap=copyMsgBtn.closest('.user-turn,.assistant-response');
    const raw=msgWrap?.classList.contains('user-turn')
      ? (msgWrap.dataset.rawText??msgWrap.querySelector('.user-message')?.textContent??'')
      : (msgWrap?.querySelector('.message-text')?.dataset.raw||msgWrap?.querySelector('.message-text')?.textContent||'');
    const setLabel=text=>{const lbl=copyMsgBtn.querySelector('span:not(.icon-slot)');if(lbl)lbl.textContent=text;else copyMsgBtn.textContent=text};
    copyTextWithFallback(raw).then(ok=>{
      clearTimeout(copyButtonTimers.get(copyMsgBtn));
      copyMsgBtn.dataset.copied=ok?'true':'false';
      setLabel(t(ok?'Copied':'Copy failed'));
      copyButtonTimers.set(copyMsgBtn,setTimeout(()=>{
        if(!copyMsgBtn.isConnected)return;
        delete copyMsgBtn.dataset.copied;
        setLabel(t('Copy'));
      },1600));
    });
    return;
  }
  const forkTurnBtn=target?.closest('[data-fork-turn]');
  if(forkTurnBtn){
    const turnId=forkTurnBtn.closest('[data-turn-id]')?.dataset.turnId||'';
    if(state.active?.id&&turnId)void forkThreadToNewChat(state.active,{lastTurnId:turnId,button:forkTurnBtn});
    return;
  }
  const reuseBtn=target?.closest('[data-reuse-prompt]');
  if(reuseBtn){
    const turnEl=reuseBtn.closest('.user-turn');
    const text=turnEl?.dataset.rawText??turnEl?.querySelector('.user-message')?.textContent??'';
    const input=$('#prompt');
    if(input&&text){
      input.value=text;
      resizePrompt();
      scheduleDraftSave();
      input.focus({preventScroll:true});
      input.setSelectionRange(text.length,text.length);
    }
    return;
  }
  const threadLink=target?.closest('a[data-codex-thread]');
  if(threadLink){
    event.preventDefault();
    const targetId=threadLink.dataset.codexThread;
    if(targetId)void openThread(targetId,{id:targetId,name:threadLink.textContent?.trim()||targetId});
    return;
  }
  const image=target?.closest('[data-image-src]');
  if(image){
    event.preventDefault();
    openImageViewer(image.dataset.imageSrc,image.dataset.imageTitle||image.querySelector('img')?.alt||'Image',image.dataset.imagePath||'');
    return;
  }
  const citation=target?.closest('a[data-file-reference]');
  const preview=target?.closest('a[data-file-preview]');
  if(preview){
    event.preventDefault();
    void openFilePreview(preview);
  }
  if(citation){
    event.preventDefault();
    dispatchEvent(new CustomEvent('codex-webui:file-reference',{detail:{
      path:citation.dataset.fileReference,
      lineStart:Number(citation.dataset.fileLineStart)||null,
      lineEnd:Number(citation.dataset.fileLineEnd)||null,
    }}));
  }
});
document.addEventListener('click',e=>{
  const path=e.composedPath();
  if(!path.includes($('#modelPicker')))closeModelMenu();
  if(!path.includes($('#permissionPicker')))closePermissionMenu();
  if(!path.includes($('#accountMenu'))&&!path.includes($('#accountButton')))toggleAccountMenu(false);
  if(!path.includes($('#sidebarSearchPanel'))&&!path.includes($('#sidebarSearchButton'))&&!path.includes($('#mobileSidebarSearch'))&&!path.includes($('#threadList')))setSidebarSearchOpen(false);
  if(!path.includes($('#sidebarHelpMenu'))&&!path.includes($('#sidebarHelpButton')))setSidebarHelpOpen(false);
  if(!path.includes($('#composerAutocomplete'))&&!path.includes($('#composer')))closeComposerAutocomplete();
  for(const menu of document.querySelectorAll('.approval-menu:not([hidden])')){
    if(!path.includes(menu.closest('.approval-split'))){
      menu.hidden=true;
      menu.closest('.approval-split')?.querySelector('.approval-menu-toggle')?.setAttribute('aria-expanded','false');
    }
  }
});
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState!=='visible'){cancelWsUpgradeProbe();return}
  probeAndRecoverConnection();
  scheduleAccountUsageRefresh();
  scheduleThreadListRefresh(0);
  scheduleActiveThreadSync(0);
});
addEventListener('offline',()=>{cancelWsUpgradeProbe();cancelSseReconnect();state.connected=false;setStatus('error','You are offline');syncTurnWorkingIndicator();toast(t('You are offline'))});
addEventListener('online',()=>{toast(t('Back online'));probeAndRecoverConnection({resetAttempts:true});scheduleThreadListRefresh(0);scheduleActiveThreadSync(0)});
addEventListener('keydown',e=>{
  if($('#filePreview').open||e.target instanceof Element&&e.target.closest('.terminal-host'))return;
  const anyModal=$('#settingsDialog').open||$('#folderDialog').open||$('#fullAccessDialog').open||$('#imageViewer').open||$('#infoDialog')?.open||$('#renameDialog')?.open||$('#threadActionSheet')?.open;
  if(e.key==='Escape'){
    if($('#imageViewer').open){e.preventDefault();closeImageViewer();return}
    if($('#folderDialog').open||$('#fullAccessDialog').open||$('#infoDialog')?.open||$('#renameDialog')?.open||$('#threadActionSheet')?.open)return;
    if(e.defaultPrevented)return;
    const openApprovalMenu=document.querySelector('.approval-menu:not([hidden])');
    if(openApprovalMenu){e.preventDefault();openApprovalMenu.hidden=true;openApprovalMenu.closest('.approval-split')?.querySelector('.approval-menu-toggle')?.setAttribute('aria-expanded','false');return}
    if(!$('#modelMenu').hidden){e.preventDefault();closeModelMenu();$('#modelButton').focus();return}
    if(!$('#permissionMenu').hidden){e.preventDefault();closePermissionMenu(true);return}
    if(!$('#accountMenu').hidden){e.preventDefault();toggleAccountMenu(false);$('#accountButton').focus();return}
    if(!$('#sidebarSearchPanel').hidden){e.preventDefault();setSidebarSearchOpen(false);return}
    if(!$('#sidebarHelpMenu').hidden){e.preventDefault();setSidebarHelpOpen(false);return}
    if($('#settingsDialog').open){e.preventDefault();closeSettings();return}
    if(document.body.classList.contains('mobile-sidebar-open')){e.preventDefault();setMobileSidebarOpen(false);return}
    if(document.body.classList.contains('side-panel-open'))setSidePanelOpen(false);
    else if(document.body.classList.contains('summary-panel-open'))setSummaryPanelOpen(false);
    else if(document.body.classList.contains('bottom-panel-open'))setBottomPanelOpen(false);
    return;
  }
  if(anyModal)return;
  const key=e.key.toLowerCase();
  if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey){
    if(key==='k'){e.preventDefault();startNewTask()}
    if(key==='b'){e.preventDefault();$('#toggleSidebar').click()}
    if(key==='f'){
      const target=e.target instanceof Element?e.target:null;
      const inNativeFindZone=Boolean(target?.closest('input,textarea,[contenteditable="true"],#reviewPanelContent'));
      if(!inNativeFindZone){
        e.preventDefault();
        if(isOverlaySidebarMode()){
          if(!document.body.classList.contains('mobile-sidebar-open'))setMobileSidebarOpen(true);
        }else if(document.body.classList.contains('desktop-sidebar-collapsed')){
          setDesktopSidebarCollapsed(false);
        }
        setSidebarSearchOpen(true);
      }
    }
    if(key==='j'){e.preventDefault();$('#toggleBottomPanel').click()}
  }
});addEventListener('resize',()=>{syncOverlayPanelMode();syncMobileViewport();for(const terminalState of Object.values(terminalStates))requestAnimationFrame(()=>fitTerminal(terminalState))});
window.visualViewport?.addEventListener('resize',syncMobileViewport);
window.visualViewport?.addEventListener('scroll',syncMobileViewport);
globalThis.__codexWebuiDebug={notify:onNotification,request:onServerRequest,state,threadListState,loadAllThreads,loadMoreThreads,reloadModels,browserState,navigateBrowser,renderChanges,renderAccount,renderHeader,refreshComposerPlaceholder,setProjectless,openImageViewer,openThread,loadInitial,startNewTask,openSettings,closeSettings,settingsRoutePage,selectedPermission,permissionThreadPolicy,permissionTurnPolicy,setPermissionMode,setPermissionProfiles,setPermissionVisibility,renderPermissionMenu,filterAppModels,renderModels,syncSelectedModelFromContext,syncTurnSnapshot,recordTurnReview,scrollOpenedThreadToBottom,openStatusDialog,openMcpDialog,openSkillsDialog,openPluginsDialog,openGoalDialog,openReviewDialog,runReviewCommand,executeSlashCommand,ensureSkillsCatalog,ensurePluginsCatalog,openRenameDialog,openThreadActionSheet,retryTurnPrompt};
function boot(){
  if(!/Mac|iPhone|iPad/i.test(navigator.platform||'')){
    for(const el of document.querySelectorAll('[data-shortcut]'))el.textContent=`Ctrl+${el.dataset.shortcut}`;
  }
  applyThemePreference(getThemePreference());
  applyCodeWrapPreference(isCodeWrapEnabled());
  syncOverlayPanelMode();
  syncMobileViewport();
  setStatus('connecting','Connecting to Codex');
  const savedProject=lsGet('codex-webui-project');
  syncPermissionControl();
  const config=JSON.parse(decodeURIComponent(document.querySelector('meta[name="webui-config"]').content));
  const bridge=globalThis.__webuiBridge;
  delete globalThis.__webuiBridge;
  state.config=config;
  if(config.projectless||savedProject==='~')setProjectless({persist:false});
  else setWorkspace(savedProject||config.defaultCwd||'.',{persist:false});
  restoreComposerDraft(lsGet(ACTIVE_THREAD_STORAGE_KEY)||null);
  refreshComposerPlaceholder();
  const initialSettingsPage=settingsRoutePage();
  if(initialSettingsPage)showSettings(initialSettingsPage,{updateRoute:false});
  connect(bridge);
}
boot();
