import {build} from 'esbuild';
import {mkdir,copyFile,rm} from 'node:fs/promises';
// dist/ui is regenerated each build so stale hashed assets (e.g. old .woff fonts) never ship.
await rm('dist/ui',{recursive:true,force:true});
for(const folder of ['dist/desktop','dist/ui'])await mkdir(folder,{recursive:true});
await build({entryPoints:['src/desktop/main.ts'],bundle:true,outdir:'dist/desktop',outExtension:{'.js':'.mjs'},platform:'node',format:'esm',external:['electron'],target:'node24'});
await build({entryPoints:['src/desktop/preload.ts'],bundle:true,outdir:'dist/desktop',outExtension:{'.js':'.cjs'},platform:'node',format:'cjs',external:['electron']});
await build({entryPoints:['src/ui/app.tsx'],bundle:true,outdir:'dist/ui',platform:'browser',target:'chrome120',loader:{'.jpg':'file','.png':'file','.svg':'file','.woff2':'file'},define:{'process.env.NODE_ENV':'"production"'}});
await copyFile('src/ui/index.html','dist/ui/index.html');
await copyFile('branding/gloam-crest.svg','dist/ui/gloam-crest.svg');
// Linux window icon (Electron cannot load .svg as a window icon), rendered from the same CC0 crest by scripts/linux-icons.mjs.
await copyFile('branding/linux-icons/256x256.png','dist/ui/ravenloft.png');
// The bundled Cinzel font is under the SIL Open Font License 1.1, which must travel with every copy.
await copyFile('node_modules/@fontsource/cinzel/LICENSE','dist/ui/cinzel-OFL.txt');
// bootstrap is bundled (not copied) so it shares src/desktop/platform-paths.ts; main.mjs and electron stay external.
await build({entryPoints:['src/desktop/bootstrap.mjs'],bundle:true,outfile:'dist/desktop/bootstrap.mjs',platform:'node',format:'esm',external:['electron','./main.mjs'],target:'node24'});
