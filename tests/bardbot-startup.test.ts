import test from 'node:test';
import assert from 'node:assert/strict';
import {bardBotStartsAtLogin} from '../src/desktop/bardbot-startup.ts';

test('Bard recognizes its named Windows login item independently of the default-name flag',()=>{
  const own={name:'RavenloftBardBot',scope:'user',enabled:true,args:[]};
  assert.equal(bardBotStartsAtLogin([own]),true);
  assert.equal(bardBotStartsAtLogin([{...own,name:'RAVENLOFTBARDBOT'}]),true);
  assert.equal(bardBotStartsAtLogin([{...own,enabled:false}]),false);
  assert.equal(bardBotStartsAtLogin([{...own,scope:'machine'}]),false);
  assert.equal(bardBotStartsAtLogin([{...own,name:'Ravenloft GM'}]),false);
  assert.equal(bardBotStartsAtLogin([]),false);
});
