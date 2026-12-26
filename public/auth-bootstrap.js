import { codexInterfaceMark } from './codex-brand.js';
import { createDomI18n, createI18n } from './i18n.js';

const $=selector=>document.querySelector(selector);
const WEBUI_BASE=(()=>{const v=document.querySelector('meta[name="webui-base"]')?.getAttribute('content')||'';return /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(v)?v:'';})();
const withBase=path=>`${WEBUI_BASE}${path}`;
const i18n=globalThis.__codexWebuiI18n||createI18n();
globalThis.__codexWebuiI18n=i18n;
globalThis.__codexWebuiDomI18n=globalThis.__codexWebuiDomI18n||createDomI18n(i18n);
const t=message=>i18n.t(message);

function start(){
  const gate=$('#passwordGate'),app=$('#app'),input=$('#passwordInput'),confirmInput=$('#passwordConfirmInput'),form=$('#passwordLoginForm'),button=$('#passwordLoginButton'),error=$('#passwordError'),title=$('#passwordTitle');
  let mode=document.querySelector('meta[name="webui-setup"]')?'setup':'login';
  $('#passwordCodexMark').innerHTML=codexInterfaceMark('password-codex-mark');
  const configure=()=>{
    const setup=mode==='setup';
    title.textContent=t(setup?'Set a LAN password':'Log in');
    gate.setAttribute('aria-label',t(setup?'Codex WebUI password setup':'Codex WebUI login'));
    input.placeholder=t(setup?'New password':'Password');
    input.autocomplete=setup?'new-password':'current-password';
    input.minLength=setup?12:0;
    input.maxLength=256;
    confirmInput.hidden=!setup;confirmInput.required=setup;confirmInput.value='';confirmInput.minLength=setup?12:0;confirmInput.maxLength=256;
    button.textContent=t(setup?'Set password':'Log in');
  };
  configure();gate.hidden=false;app.setAttribute('aria-hidden','true');app.inert=true;requestAnimationFrame(()=>input.focus());
  const setError=message=>{
    if(!message){error.hidden=true;input.removeAttribute('aria-invalid');confirmInput.removeAttribute('aria-invalid');return}
    error.textContent=message;error.hidden=false;input.setAttribute('aria-invalid','true');
  };
  form.onsubmit=async event=>{
    event.preventDefault();setError('');
    if(mode==='setup'&&input.value.length<12){setError(t('Password must be at least 12 characters'));input.focus();return}
    if(mode==='setup'&&input.value!==confirmInput.value){setError(t('Passwords do not match'));confirmInput.setAttribute('aria-invalid','true');confirmInput.select();return}
    const endpoint=withBase(mode==='setup'?'/api/auth/setup':'/api/auth/login');
    button.disabled=true;button.textContent=t(mode==='setup'?'Setting password…':'Logging in…');
    try{
      const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:input.value})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok){
        if(mode==='setup'&&response.status===409){mode='login';input.value='';configure();throw new Error(t('A password was already set. Log in to continue.'));}
        throw new Error(data.error||t(mode==='setup'?'Unable to set the password':'Unable to log in'));
      }
      input.value='';confirmInput.value='';
      location.reload();
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason));input.select()}
    finally{button.disabled=false;button.textContent=t(mode==='setup'?'Set password':'Log in')}
  };
}

start();
