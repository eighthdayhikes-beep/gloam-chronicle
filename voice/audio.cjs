'use strict';
const MAX_SECONDS=45;
const RATE=48000, CHANNELS=2, BYTES_PER_SAMPLE=2;
const MAX_PCM_BYTES=MAX_SECONDS*RATE*CHANNELS*BYTES_PER_SAMPLE;
const MAX_WAV_BASE64=4*Math.ceil((44+MAX_SECONDS*16000*2)/3);
function decodeBardWav(value) {
  if(typeof value!=='string'||value.length>MAX_WAV_BASE64)throw Error('Invalid voice clip');
  const wav=Buffer.from(value,'base64');
  if(wav.length<46||wav.length>44+MAX_SECONDS*16000*2||wav.length%2||wav.toString('base64')!==value||
    wav.toString('latin1',0,4)!=='RIFF'||wav.readUInt32LE(4)!==wav.length-8||
    wav.toString('latin1',8,16)!=='WAVEfmt '||wav.readUInt32LE(16)!==16||
    wav.readUInt16LE(20)!==1||wav.readUInt16LE(22)!==1||wav.readUInt32LE(24)!==16000||
    wav.readUInt32LE(28)!==32000||wav.readUInt16LE(32)!==2||wav.readUInt16LE(34)!==16||
    wav.toString('latin1',36,40)!=='data'||wav.readUInt32LE(40)!==wav.length-44)throw Error('Invalid voice clip');
  return wav;
}
function pcm48kStereoToWav16kMono(pcm) {
  if(!Buffer.isBuffer(pcm)||pcm.length<4||pcm.length>MAX_PCM_BYTES||pcm.length%4)throw Error('Invalid PCM');
  const inputFrames=Math.floor(pcm.length/4);
  const outputFrames=Math.floor(inputFrames/3);
  if(outputFrames===0)throw Error('Audio too short');
  const length=outputFrames*2, wav=Buffer.alloc(44+length);
  wav.write('RIFF',0,'ascii');wav.writeUInt32LE(36+length,4);
  wav.write('WAVE',8,'ascii');wav.write('fmt ',12,'ascii');
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);
  wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);
  wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);wav.write('data',36,'ascii');
  wav.writeUInt32LE(length,40);
  for(let frame=0;frame<outputFrames;frame++){
    let sample=0;
    for(let j=0;j<3;j++){
      const offset=(frame*3+j)*4;
      sample+=pcm.readInt16LE(offset)+pcm.readInt16LE(offset+2);
    }
    wav.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(sample/6))),44+frame*2);
  }
  return wav;
}
module.exports={MAX_PCM_BYTES,MAX_WAV_BASE64,decodeBardWav,pcm48kStereoToWav16kMono};
