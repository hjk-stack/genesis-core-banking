import {readFile} from 'node:fs/promises';

// Serve only the application's public scripts and styles in loopback browser fixtures.
export async function servePublicAsset(req,res) {
 const path=req.url.split('?')[0];
 if(req.method!=='GET'||!/^\/[a-z][a-z0-9-]*\.(?:mjs|css)$/.test(path))return false;
 try {
  const body=await readFile(new URL('../../public'+path,import.meta.url));
  res.writeHead(200,{'content-type':path.endsWith('.mjs')?'text/javascript':'text/css'});
  res.end(body);
 } catch(error) {
  if(error.code!=='ENOENT')throw error;
  res.writeHead(404);res.end();
 }
 return true;
}
