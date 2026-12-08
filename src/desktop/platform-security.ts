/**
 * Credential and sandbox policy per platform (Linux port task 3). Pure functions; the secret-storage
 * backend, command-line switches, environment and /proc reader are injected so every rule is
 * unit-tested on Windows.
 *
 * win32 is unchanged: these helpers return "no restriction" there and the callers keep their
 * original Windows code paths and messages.
 */

// ---------- secret storage (Discord bot token, saved sign-ins) ----------

/** Electron's safeStorage.getSelectedStorageBackend() values on Linux. */
export type SecretBackend='basic_text'|'gnome_libsecret'|'kwallet'|'kwallet5'|'kwallet6'|'unknown'|string;

/** Backends that do not really protect secrets: basic_text is a hard-coded key; unknown is unverified. */
export function weakSecretBackend(backend:SecretBackend|undefined|null):boolean{
  return !backend||backend==='basic_text'||backend==='unknown';
}

export function secretBackendLabel(backend:SecretBackend|undefined|null):string{
  if(backend==='gnome_libsecret')return 'GNOME Keyring / Secret Service';
  if(backend==='kwallet'||backend==='kwallet5'||backend==='kwallet6')return 'KWallet';
  return 'no desktop keyring';
}

export const KEYRING_GUIDANCE='Install and unlock a desktop keyring (GNOME Keyring, KWallet, or KeePassXC with its Secret Service turned on), '+
  'or start Gloam Chronicle with --password-store=gnome-libsecret (or --password-store=kwallet6), then try again.';

export interface SecretPolicy{
  /** A bot token may be stored and read. */
  ok:boolean;
  /** Why not (empty when ok). */
  reason:string;
  /** One sentence for the setup screen about where the token is kept. */
  note:string;
}
/** Windows text, unchanged from 0.1.0-alpha.2. */
export const WINDOWS_TOKEN_NOTE='Connect your own Discord bot (the Bard). The token is encrypted on this PC with your Windows account and never leaves it.';

/**
 * May the Discord bot token be stored? win32: whenever safeStorage reports encryption (as before).
 * posix: also refuses the basic_text/unknown backends, which only obfuscate the token.
 */
export function secretStorePolicy(platform:string,backend:SecretBackend|undefined|null,encryptionAvailable:boolean):SecretPolicy{
  if(platform==='win32')return {ok:encryptionAvailable,reason:encryptionAvailable?'':'Windows account encryption is unavailable; refusing to store a bot token',note:WINDOWS_TOKEN_NOTE};
  if(weakSecretBackend(backend))return {ok:false,
    reason:'Gloam Chronicle will not store the Discord bot token: no desktop keyring is available (secret storage: '+(backend||'unknown')+'), so the token could only be obfuscated, not encrypted. '+KEYRING_GUIDANCE,
    note:'Connect your own Discord bot (the Bard). The token is stored only when a desktop keyring can encrypt it, and never leaves this computer.'};
  if(!encryptionAvailable)return {ok:false,
    reason:'Gloam Chronicle will not store the Discord bot token: the desktop keyring ('+secretBackendLabel(backend)+') is locked or unavailable. Unlock it and try again.',
    note:'Connect your own Discord bot (the Bard). The token is encrypted on this computer with your desktop keyring ('+secretBackendLabel(backend)+') and never leaves it.'};
  return {ok:true,reason:'',note:'Connect your own Discord bot (the Bard). The token is encrypted on this computer with your desktop keyring ('+secretBackendLabel(backend)+') and never leaves it.'};
}

// ---------- "Stay signed in" for the embedded Roll20 / D&D Beyond views ----------

export interface SigninPolicy{
  /** 0 when saved sign-ins are not allowed on this computer ("Sign out when I quit" is forced). */
  forcedDays:0|null;
  /** Why the choice is forced (empty otherwise). */
  reason:string;
  /** Where saved sign-ins are kept, for the settings screen. */
  note:string;
}
/**
 * win32: every choice, as before (the Windows build does not turn on Chromium cookie encryption, so the
 * copy says only what is true: the sign-in stays in Gloam Chronicle's own profile folder under your Windows account).
 * posix: with basic_text/unknown, saved cookies would be protected only by a fixed key, so the choice is
 * forced to "Sign out when I quit" and the reason is shown. The same applies when a keyring backend is
 * reported but encryption is not available (keyring locked, unavailable or the unlock prompt cancelled).
 * encryptionAvailable is ignored on win32.
 */
export function signinPolicy(platform:string,backend:SecretBackend|undefined|null,encryptionAvailable=true):SigninPolicy{
  if(platform==='win32')return {forcedDays:null,reason:'',
    note:'Roll20 and D&D Beyond remember your sign-in on this PC, only inside Gloam Chronicle’s own profile folder under your Windows account, kept apart from any web browser.'};
  if(weakSecretBackend(backend))return {forcedDays:0,
    reason:'No desktop keyring is available (secret storage: '+(backend||'unknown')+'), so a saved sign-in could not be encrypted. Gloam Chronicle signs out of Roll20 and D&D Beyond when it quits. '+KEYRING_GUIDANCE,
    note:'Roll20 and D&D Beyond sign-ins are kept in memory only and erased when Gloam Chronicle quits.'};
  if(!encryptionAvailable)return {forcedDays:0,
    reason:'The desktop keyring ('+secretBackendLabel(backend)+') is locked or unavailable, so a saved sign-in could not be encrypted. Gloam Chronicle signs out of Roll20 and D&D Beyond when it quits. Unlock the keyring and restart Gloam Chronicle to stay signed in.',
    note:'Roll20 and D&D Beyond sign-ins are kept in memory only and erased when Gloam Chronicle quits.'};
  return {forcedDays:null,reason:'',
    note:'Roll20 and D&D Beyond remember your sign-in on this computer, inside Gloam Chronicle’s own profile folder (readable only by your account), encrypted with your desktop keyring ('+secretBackendLabel(backend)+') and kept apart from any web browser.'};
}
/** The sign-in period actually used: the GM's choice unless the platform forces sign-out on quit. */
export function effectiveSigninDays(stored:number,policy:SigninPolicy):number{
  return policy.forcedDays===null?stored:policy.forcedDays;
}
/** Refuse a longer period when it is forced to 0. Returns the days to store. */
export function checkSigninChoice(days:number,policy:SigninPolicy):number{
  if(policy.forcedDays!==null&&days!==policy.forcedDays)throw Error(policy.reason);
  return days;
}
/** The policy fields the Connection tab shows (part of v5-signin-status). */
export function signinPolicyStatus(policy:SigninPolicy):{note:string;forced:boolean;reason:string}{
  return {note:policy.note,forced:policy.forcedDays!==null,reason:policy.reason};
}

// ---------- Chromium sandbox for embedded third-party pages ----------

/** Chromium switches that turn all or part of the Linux renderer sandbox off. */
export const SANDBOX_OFF_SWITCHES=['no-sandbox','disable-namespace-sandbox','disable-seccomp-filter-sandbox','disable-setuid-sandbox'] as const;

export const EMBED_SANDBOX_ADVICE='Open Roll20 or D&D Beyond in your web browser instead. To use the embedded views, install Gloam Chronicle from the .deb package '+
  '(it sets up the sandbox) and never start it with --no-sandbox, ELECTRON_DISABLE_SANDBOX or as root.';

function refusal(why:string){return 'Embedded Roll20 and D&D Beyond are off because '+why+'. '+EMBED_SANDBOX_ADVICE;}

/** Fast first pass from the browser process's own switches and environment. '' = no problem. win32: always ''. */
export function sandboxSwitchProblem(platform:string,hasSwitch:(name:string)=>boolean,env:Readonly<Record<string,string|undefined>>):string{
  if(platform==='win32')return '';
  for(const name of SANDBOX_OFF_SWITCHES)if(hasSwitch(name))return refusal('Gloam Chronicle was started with --'+name);
  if(env.ELECTRON_DISABLE_SANDBOX!==undefined)return refusal('ELECTRON_DISABLE_SANDBOX is set');
  return '';
}

/** The Seccomp mode from /proc/<pid>/status (0 off, 1 strict, 2 filter), or null when absent. */
export function parseSeccompMode(status:string):number|null{
  const match=/^Seccomp:\s*(\d+)\s*$/m.exec(status);
  return match?Number(match[1]):null;
}

/** How many PID namespaces a process is visible in (count of NSpid values), or null when the kernel has no NSpid. */
export function nsPidDepth(status:string):number|null{
  const match=/^NSpid:[ \t]*([\d \t]+)$/m.exec(status);
  return match?match[1].split(/[ \t]+/).filter(Boolean).length:null;
}

export interface ProcReader{
  readFile(p:string):string;
  readlink(p:string):string;
}
/**
 * Is this renderer really sandboxed? Linux: /proc/<pid>/status must show Seccomp filter mode (2) and the
 * renderer must live in its own PID namespace (namespace or setuid sandbox), judged from NSpid depth in
 * the world-readable status files, else from /proc/<pid>/ns/pid. Fails closed when /proc
 * cannot be read. Other platforms: '' (no /proc check available; win32 never calls this).
 */
export function rendererSandboxProblem(pid:number,platform:string,proc:ProcReader):string{
  if(platform!=='linux')return '';
  if(!Number.isSafeInteger(pid)||pid<=0)return refusal('the sandbox of the page renderer could not be checked (no renderer process)');
  let status:string;
  try{status=proc.readFile('/proc/'+pid+'/status');}catch{return refusal('the sandbox of the page renderer could not be checked (/proc unavailable)');}
  const mode=parseSeccompMode(status);
  if(mode!==2)return refusal('the page renderer has no seccomp sandbox (Seccomp mode '+(mode===null?'unknown':mode)+')');
  // NSpid lists the process id in every nested PID namespace. The status file is world-readable, so this
  // also works for the setuid sandbox, whose non-dumpable renderers hide /proc/<pid>/ns from the browser.
  const rendererDepth=nsPidDepth(status);
  let selfDepth:number|null=null;
  try{selfDepth=nsPidDepth(proc.readFile('/proc/self/status'));}catch{}
  if(rendererDepth!==null&&selfDepth!==null){
    if(rendererDepth<=selfDepth)return refusal('the page renderer shares Gloam Chronicle’s process namespace (no namespace sandbox)');
    return '';
  }
  let renderer:string,browser:string;
  try{renderer=proc.readlink('/proc/'+pid+'/ns/pid');browser=proc.readlink('/proc/self/ns/pid');}
  catch{return refusal('the sandbox of the page renderer could not be checked (PID namespace unreadable)');}
  if(!renderer||renderer===browser)return refusal('the page renderer shares Gloam Chronicle’s process namespace (no namespace sandbox)');
  return '';
}

/** Checks the embed classes run before opening and after each navigation. '' = allowed. */
export interface EmbedSandboxGuard{
  /** Before any remote page loads (switches, and a sandboxed Gloam Chronicle renderer as a proxy). */
  preflight(window:{webContents:{getOSProcessId():number}}):string;
  /** The embed's own renderer, once it exists. */
  renderer(contents:{getOSProcessId():number}):string;
}
export function embedSandboxGuard(platform:string,hasSwitch:(name:string)=>boolean,env:Readonly<Record<string,string|undefined>>,proc:ProcReader):EmbedSandboxGuard{
  return {
    preflight:window=>sandboxSwitchProblem(platform,hasSwitch,env)||rendererSandboxProblem(window.webContents.getOSProcessId(),platform,proc),
    renderer:contents=>sandboxSwitchProblem(platform,hasSwitch,env)||rendererSandboxProblem(contents.getOSProcessId(),platform,proc)
  };
}
