const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {downloadLocalImage}=require('../src/render-local-image.cjs');

test('image download saves actual bytes inside workspace and rejects escape and overwrite',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'minion-download-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmWQAAAAASUVORK5CYII=','base64');
  t.mock.method(globalThis,'fetch',async(url)=>{
    const response=new Response(png,{headers:{'content-type':'image/png'}});
    Object.defineProperty(response,'url',{value:String(url)});
    return response;
  });
  const result=await downloadLocalImage(root,{url:'https://example.com/reference.png',output:'reference.png'});
  assert.deepEqual(fs.readFileSync(result.file),png);
  assert.equal(result.type,'image/png');
  await assert.rejects(downloadLocalImage(root,{url:'https://example.com/reference.png',output:'../escape.png'}),/вне рабочей/);
  await assert.rejects(downloadLocalImage(root,{url:'https://example.com/reference.png',output:'reference.png'}),{code:'EEXIST'});
  await assert.rejects(downloadLocalImage(root,{url:'https://example.com/reference.png',output:'reference.jpg'}),/Расширение/);
});
