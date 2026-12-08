// Linux test kit: the Whisper setup script (voice/setup-linux.sh), that the .deb ships it, and the tester guide
// (LINUX-TESTING.md). Static checks only; the script is executed (syntax check and --help) only on a Linux host.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {whisperPythonPath} from '../src/desktop/voice-runtime.ts';
// @ts-ignore plain ESM helper without type declarations
import {expectedLayout} from '../scripts/check-deb.mjs';

const root=path.resolve(import.meta.dirname,'..');
const src=(rel:string)=>readFileSync(path.join(root,rel),'utf8');
const pkg=JSON.parse(src('package.json'));
const script=src('voice/setup-linux.sh');
/** The script without comment lines (the header explains things in prose). */
const code=script.split('\n').filter(line=>!/^\s*#/.test(line)).join('\n');
/** A shell line with its quoted strings emptied (what is left is run, not printed). */
const stripQuotes=(line:string)=>line.replace(/"(?:[^"\\]|\\.)*"/g,'""').replace(/'[^']*'/g,"''");
const platformDirs=createRequire(import.meta.url)('../voice/platform-dirs.cjs');

test('setup-linux.sh: bash shebang, refuses non-bash shells first, then strict mode, LF endings, no sudo of its own, refuses root',()=>{
  assert.ok(script.startsWith('#!/usr/bin/env bash\n'),'bash shebang');
  assert.equal(script.includes('\r'),false,'LF line endings only');
  const commands=script.split('\n').slice(1).filter(line=>line.trim()!==''&&!line.trim().startsWith('#'));
  // `sh setup-linux.sh` ignores the shebang: a plain POSIX check stops it before any bash-only syntax.
  assert.deepEqual(commands.slice(0,5),[
    'if [ -z "${BASH_VERSION:-}" ]; then',
    "  printf '%s\\n' 'setup-linux.sh: this script needs bash. Run with bash: bash setup-linux.sh' >&2",
    '  exit 2',
    'fi',
    'set -euo pipefail',
  ]);
  assert.match(src('LINUX-TESTING.md'),/\n```sh\nbash "\/opt\/Gloam Chronicle\/resources\/voice\/setup-linux\.sh"\n```\n/,'the guide runs it with bash');
  assert.match(src('LINUX-TESTING.md'),/`bash setup-linux\.sh`/);
  assert.doesNotMatch(src('LINUX-TESTING.md'),/(^|\n)(sh |\.\/|\/opt\/)[^\n]*setup-linux\.sh\n/,'never sh, ./ or a bare path for the script');
  // sudo appears only inside the apt hints the script prints, never as a command it runs.
  for(const line of code.split('\n'))assert.doesNotMatch(stripQuotes(line),/\bsudo\b/,'sudo outside a printed message: '+line.trim());
  assert.ok(code.split('\n').filter(l=>/sudo apt install/.test(l)).every(l=>/^\s*(command -v python3 .*\|\| )?fail /.test(l)),'apt hints are printed by fail');
  assert.doesNotMatch(code,/(^|[;&|(`]|\$\()\s*sudo\b/m);
  assert.doesNotMatch(code,/\b(pkexec|doas|su -c|apt-get install|apt install -y)\b/);
  assert.match(code,/if \[ "\$\(id -u\)" = '0' \]; then\n\s*fail /,'refuses to run as root');
  assert.match(code,/if \[ "\$\(uname -s\)" != 'Linux' \]; then/);
});

test('setup-linux.sh: requirements.txt is read from the script\'s own folder (source checkout and /opt install)',()=>{
  assert.match(code,/script_dir=\$\(CDPATH='' cd -- "\$\(dirname -- "\$\{BASH_SOURCE\[0\]\}"\)" && pwd -P\)/);
  assert.match(code,/\nrequirements="\$script_dir\/requirements\.txt"\n/);
  assert.match(code,/if \[ ! -f "\$requirements" \]; then\n\s*fail /);
  assert.match(code,/"\$venv_python" -m pip install --disable-pip-version-check -r "\$requirements"/);
  assert.equal((code.match(/requirements\.txt/g)||[]).length,(code.match(/\$script_dir\/requirements\.txt|requirements\.txt was not found/g)||[]).length,
    'no other requirements path (never relative to the working directory)');
  assert.ok(existsSync(path.join(root,'voice','requirements.txt')),'requirements.txt sits next to the script in the source tree');
  // Whisper only: nothing from the Windows-only Qwen engine.
  assert.doesNotMatch(src('voice/requirements.txt'),/qwen|llama/i);
  assert.match(src('voice/requirements.txt'),/^faster-whisper/m);
  assert.doesNotMatch(code,/qwen|llama|asr-profile/i);
});

/** Evaluates the script's folder assignments for a synthetic HOME / XDG_DATA_HOME (no shell involved). */
function scriptPaths(env:{HOME:string,XDG_DATA_HOME?:string}){
  const assign=(name:string)=>{
    const m=new RegExp('^\\s*'+name+'="([^"]*)"$','m').exec(code);
    assert.ok(m,'missing assignment '+name);
    return m[1];
  };
  // data_dir has two assignments: XDG_DATA_HOME when absolute, else <home>/.local/share.
  assert.match(code,/if \[ -n "\$\{XDG_DATA_HOME:-\}" \] && is_absolute "\$XDG_DATA_HOME"; then\n\s*data_dir="\$XDG_DATA_HOME"\nelse\n\s*data_dir="\$home_dir\/\.local\/share"\nfi/);
  const vars:Record<string,string>={home_dir:env.HOME,data_dir:env.XDG_DATA_HOME&&env.XDG_DATA_HOME.startsWith('/')?env.XDG_DATA_HOME:env.HOME+'/.local/share'};
  const expand=(text:string)=>text.replace(/\$\{?([a-z_]+)\}?/g,(_,name)=>{assert.ok(name in vars,'unknown variable '+name);return vars[name];});
  for(const name of ['ravenloft_data','venv_dir','venv_python','model_dir'])vars[name]=expand(assign(name));
  return vars;
}

test('setup-linux.sh: the venv and model land exactly where the app and the bot look by default',()=>{
  for(const env of [{HOME:'/home/tester'},{HOME:'/home/tester',XDG_DATA_HOME:'/data/xdg'},{HOME:'/home/tester',XDG_DATA_HOME:'relative/xdg'}]){
    const paths=scriptPaths(env),homedir=()=>env.HOME;
    assert.equal(paths.venv_python,whisperPythonPath(env,'posix',homedir),'src/desktop/voice-runtime.ts default');
    assert.equal(paths.venv_python,platformDirs.whisperPython(env,'linux',homedir),'voice/platform-dirs.cjs default');
    const data=env.XDG_DATA_HOME?.startsWith('/')?env.XDG_DATA_HOME:'/home/tester/.local/share';
    assert.equal(paths.venv_dir,data+'/Ravenloft/voice-python');
    // voice/transcriber.py: <Ravenloft data>/models/faster-whisper-base.en
    assert.equal(paths.model_dir,data+'/Ravenloft/models/faster-whisper-base.en');
  }
  assert.match(src('voice/transcriber.py'),/yield ravenloft_data\(\) \/ "models" \/ "faster-whisper-base\.en"/);
  // HOME is used only when absolute (like platform-paths.ts), else the account's passwd entry; never the cwd.
  assert.match(code,/if ! is_absolute "\$home_dir"; then\n\s*home_dir=\$\(getent passwd "\$\(id -u\)"/);
  assert.match(code,/is_absolute "\$home_dir" \|\| fail /);
});

test('setup-linux.sh: Python 3.10+, venv/ensurepip with an apt hint, model download as voice/README.md describes, idempotent',()=>{
  assert.match(code,/command -v python3 >\/dev\/null 2>&1 \|\| fail '[^']*sudo apt install python3 python3-venv'/);
  assert.match(code,/sys\.version_info >= \(3, 10\)/);
  assert.match(src('voice/README.md'),/Python 3\.10 or newer/,'the README states the same minimum');
  assert.match(code,/python3 -c 'import venv, ensurepip'/);
  assert.match(code,/sudo apt install python3-venv/);
  // README's Linux section downloads base.en into <data>/Ravenloft/models/faster-whisper-base.en; so does the script.
  const readme=src('voice/README.md'),linux=readme.slice(readme.indexOf('## Linux'));
  assert.match(linux,/download_model\('base\.en', output_dir=os\.path\.expanduser\('~\/\.local\/share\/Ravenloft\/models\/faster-whisper-base\.en'\)\)/);
  assert.match(code,/from faster_whisper import download_model; download_model\("base\.en", output_dir=sys\.argv\[1\]\)' "\$model_dir"/,
    'the folder is passed as an argument, never pasted into Python code');
  // Re-running skips finished steps.
  // An existing environment counts as healthy only when its own pip runs; otherwise it is rebuilt in place.
  assert.match(code,/\nif \[ -x "\$venv_python" \] && "\$venv_python" -m pip --version >\/dev\/null 2>&1; then\n\s*say "Python environment already exists: \$venv_dir"\nelse\n\s*say "Creating the Python environment in \$venv_dir \.\.\."\n\s*mkdir -p -- "\$ravenloft_data"\n\s*python3 -m venv --clear -- "\$venv_dir"\nfi\n/);
  assert.doesNotMatch(code,/-c 'import sys' >/,'a bare interpreter check is not enough (pip may be missing)');
  assert.equal((code.match(/python3 -m venv/g)||[]).length,1);
  assert.equal((code.match(/--clear/g)||[]).length,1,'--clear only when the pip check failed');
  assert.match(code,/if \[ -f "\$model_dir\/model\.bin" \]; then/);
  assert.doesNotMatch(code,/rm -rf|rm -r /,'never deletes folders itself');
  assert.match(code,/umask 077/);
  // Every variable expansion is quoted (no word splitting of paths with spaces).
  // (The script_dir line nests quotes inside $(...); it is matched exactly in another test.)
  for(const line of code.split('\n').filter(l=>!l.startsWith('script_dir=$(CDPATH='))){
    assert.doesNotMatch(stripQuotes(line),/\$\{?[A-Za-z_]/,'unquoted expansion: '+line.trim());
  }
});

test('setup-linux.sh: package.json ships it with requirements.txt; the deb gate requires both',()=>{
  const voice=pkg.build.extraResources.find((r:{from:string})=>r.from==='voice');
  assert.equal(voice.to,'voice');
  for(const file of ['setup-linux.sh','requirements.txt'])assert.ok(voice.filter.includes(file),file+' ships in resources/voice');
  const layout=expectedLayout(pkg);
  assert.equal(layout.voiceSetup,'/opt/Gloam Chronicle/resources/voice/setup-linux.sh');
  assert.equal(path.posix.dirname(layout.voiceSetup),path.posix.dirname(layout.voiceRequirements));
  assert.equal(path.posix.dirname(layout.voiceSetup),path.posix.dirname(layout.bot));
});

test('LINUX-TESTING.md: verify, keyring, install, sign-in, Jan, test bot, setup script, report paths, limits, uninstall',()=>{
  const guide=src('LINUX-TESTING.md');
  for(const needle of ['sha256sum -c SHA256SUMS','linux-test-v','GNOME Keyring','KWallet','sudo apt install ./gloam-chronicle_',
    'Roll20','D&D Beyond','RAVENLOFT_JAN_SETTINGS','~/.local/share/Jan/data/settings.json','test Discord',
    'Never use a production bot token','/opt/Gloam Chronicle/resources/voice/setup-linux.sh','Whisper only',
    '~/.local/state/ravenloft-living-chronicle/diagnostics/','startup.log','bootstrap.log','bardbot-events.log',
    'no AppImage, snap or Flatpak','no ARM','Qwen3-ASR speech engine is Windows-only','sudo apt remove gloam-chronicle',
    '~/.config/ravenloft-living-chronicle'])
    assert.ok(guide.includes(needle),'LINUX-TESTING.md lacks: '+needle);
  assert.match(guide,/\*\*Never send\*\* bot tokens/);
  for(const line of guide.split('\n').filter(l=>l.includes('--no-sandbox')))
    assert.match(line,/Never start it with `--no-sandbox`/,'--no-sandbox is only ever mentioned as a warning');
  assert.doesNotMatch(guide,/ELECTRON_DISABLE_SANDBOX|--disable-gpu-sandbox|--disable-seccomp/);
  // The diagnostics, profile and Jan paths are the app's own defaults.
  assert.match(src('src/desktop/platform-paths.ts'),/V5_PROFILE_FOLDER,'diagnostics'/);
  assert.match(src('voice/diagnostics.cjs'),/'bardbot-events\.log'/);
  assert.match(src('src/desktop/bootstrap.mjs'),/'bootstrap\.log'/);
  // Public names only.
  assert.doesNotMatch(guide,/Volothamp|Barovia|Gyoza|OnlyL|ravenloft-v5-preview|ravenloft-gm-desktop|C:\\/i);
  // Linked from README's Linux section and the changelog.
  const readme=src('README.md'),linux=readme.slice(readme.indexOf('## Linux (experimental)'),readme.indexOf('## First run'));
  assert.match(linux,/\[LINUX-TESTING\.md\]\(LINUX-TESTING\.md\)/);
  const changelog=src('CHANGELOG.md'),unreleased=changelog.slice(changelog.indexOf('## [Unreleased]'),changelog.indexOf('## [0.1.0-alpha.3]'));
  assert.match(unreleased,/LINUX-TESTING\.md/);
  assert.match(unreleased,/setup-linux\.sh/);
  assert.match(unreleased,/draft/i);
});

test('Linux only: setup-linux.sh parses with bash and prints its usage',{skip:process.platform!=='linux'&&'runs bash on the real host'},()=>{
  const file=path.join(root,'voice','setup-linux.sh');
  execFileSync('bash',['-n',file]);
  assert.match(execFileSync('bash',[file,'--help'],{encoding:'utf8'}),/Usage: setup-linux\.sh/);
});
