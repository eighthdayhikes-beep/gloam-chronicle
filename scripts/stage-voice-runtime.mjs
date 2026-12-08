// Copies voice/node_modules to voice/vendor for packaging. Windows: unchanged since alpha.1.
// Linux build host: fresh linux-x64 install, foreign-platform packages dropped, DAVE ELF binary
// asserted (scripts/voice-staging.mjs). Never copies voice/.env or any credential.
import {stageVoiceRuntime} from './voice-staging.mjs';
const result=await stageVoiceRuntime();
if(result.target)console.log('Voice runtime staged for '+result.target+'; removed other-platform packages: '+(result.removed.join(', ')||'none')+'.');
console.log('Bard isolated vendor runtime staged, no credentials copied.');
