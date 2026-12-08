export const bardBotStartupName='RavenloftBardBot';
export const bardBotBackgroundSwitch='--bardbot-background';

interface LoginItem {
  name:string;
  scope:string;
  enabled:boolean;
}

// Electron filters launchItems by executable path. Its legacy openAtLogin flag
// checks the AppUserModelID registry value even when the caller uses a custom name.
// Its returned args omit switches such as --bardbot-background.
export function bardBotStartsAtLogin(items:readonly LoginItem[]){
  return items.some(item=>item.name.toLowerCase()===bardBotStartupName.toLowerCase()&&
    item.scope==='user'&&item.enabled);
}
