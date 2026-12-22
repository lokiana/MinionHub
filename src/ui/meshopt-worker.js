'use strict';
// Local meshoptimizer 0.25.0. Decoding stays off the Electron UI thread.
importScripts('vendor/meshoptimizer/meshopt_decoder.js');
self.onmessage=async ({data:{id,args}})=>{
  try {
    const bytes=await MeshoptDecoder.decodeGltfBufferAsync(...args);
    self.postMessage({id,bytes},[bytes.buffer]);
  } catch { self.postMessage({id}); }
};
