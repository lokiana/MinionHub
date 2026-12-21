'use strict';

const http=require('node:http');
const {randomBytes,createHash}=require('node:crypto');

const resource='https://msapi.tripo3d.ai/mcp';
const oauth='https://oauth.tripo3d.ai/oauth2/';
const scope='asset:read asset:download asset:upload asset:create asset:edit task:read offline_access';
const reconnect='Войдите в Tripo Studio заново через API Usage.';
const noCredits='Недостаточно кредитов Tripo Studio. Остановите генерацию. Платный API не используется.';
const nonce=()=>randomBytes(32).toString('base64url');
const denied=message=>Object.assign(Error(message),{notAccepted:true,credits:message===noCredits});

async function oauthRequest(fetcher,route,params,signal) {
  const form=route==='token';
  let response,data;
  try {
    response=await fetcher(oauth+route,{method:'POST',redirect:'error',
      headers:{'Content-Type':form?'application/x-www-form-urlencoded':'application/json'},
      body:form?new URLSearchParams(params):JSON.stringify(params),
      signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])});
    data=await response.json();
  } catch {
    signal.throwIfAborted();
    throw Error('Сервер входа Tripo Studio не ответил.');
  }
  if (!response.ok || data?.error) throw Error(form?reconnect:'Tripo Studio отклонил регистрацию MinionHub.');
  return data;
}

async function token(fetcher,clientId,params,signal) {
  const data=await oauthRequest(fetcher,'token',{client_id:clientId,resource,...params},signal);
  if (!data?.access_token || typeof data.access_token!=='string') throw Error(reconnect);
  return {clientId,access:data.access_token,refresh:data.refresh_token || params.refresh_token,
    expires:Date.now()+1000*(Number(data.expires_in) || 3600)};
}

async function refresh(fetcher,credentials) {
  if (!credentials.refresh) throw Error(reconnect);
  return token(fetcher,credentials.clientId,{grant_type:'refresh_token',refresh_token:credentials.refresh},AbortSignal.timeout(25000));
}

// One loopback callback per login. No codes or credentials go through the renderer.
async function login(fetcher,openBrowser,cancel) {
  const signal=AbortSignal.any([cancel,AbortSignal.timeout(300000)]);
  const state=nonce(),verifier=nonce();
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const callback=Promise.withResolvers();
  let redirect,received=false;
  const server=http.createServer((req,res)=>{
    const url=URL.parse(req.url,redirect);
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    if (!redirect || !url || received || req.method!=='GET' || req.headers.host!==new URL(redirect).host ||
        url.origin+url.pathname!==redirect || url.searchParams.get('state')!==state) {
      res.writeHead(400).end('Неверный запрос.');
      return;
    }
    received=true;
    const code=url.searchParams.get('error')?null:url.searchParams.get('code');
    res.end(code?'Вернитесь в MinionHub для проверки подключения к Tripo Studio.':'Доступ не предоставлен. Вернитесь в MinionHub.');
    callback.resolve(code);
  });
  const stop=()=>callback.resolve(null);
  signal.addEventListener('abort',stop,{once:true});
  try {
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,'127.0.0.1',resolve);
    });
    redirect='http://127.0.0.1:'+server.address().port+'/oauth/callback';
    const client=await oauthRequest(fetcher,'register',{client_name:'MinionHub (Tripo Studio)',
      redirect_uris:[redirect],grant_types:['authorization_code','refresh_token'],response_types:['code'],
      token_endpoint_auth_method:'none',scope},signal);
    if (!client?.client_id) throw Error('Tripo Studio не зарегистрировал MinionHub.');
    const query=new URLSearchParams({response_type:'code',client_id:client.client_id,redirect_uri:redirect,
      state,scope,resource,code_challenge:challenge,code_challenge_method:'S256'});
    signal.throwIfAborted();
    try { await openBrowser(oauth+'auth?'+query); }
    catch { throw Error('Не удалось открыть браузер для входа в Tripo Studio.'); }
    const code=await callback.promise;
    if (!code) throw Error('Вход в Tripo Studio отменён или время ожидания истекло.');
    return await token(fetcher,client.client_id,{code,code_verifier:verifier,redirect_uri:redirect,grant_type:'authorization_code'},signal);
  } finally {
    signal.removeEventListener('abort',stop);
    server.close();
    server.closeAllConnections();
  }
}

async function readReply(response,id) {
  const sse=response.headers.get('content-type')?.includes('text/event-stream');
  if (!sse) return response.json();
  const decoder=new TextDecoder();
  let text='';
  for await (const chunk of response.body) {
    text+=decoder.decode(chunk,{stream:true});
    if (text.length>4*1024*1024) throw Error();
    const events=text.split(/\r?\n\r?\n/);
    text=events.pop();
    for (const event of events) {
      const payload=event.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n').trim();
      if (!payload) continue;
      const message=JSON.parse(payload);
      if (message.id===id) return message;
    }
  }
  throw Error();
}

function failure(value) {
  const text=JSON.stringify(value);
  if (/insufficient[ _-]+(?:balance|credits)|not enough credits|credit[s _-]*(exhausted|insufficient)|out of credits/i.test(text)) return denied(noCredits);
  return Error('Tripo Studio отклонил операцию. Сверьте параметры через describe и статус исходного задания. API не используется.');
}

class StudioClient {
  constructor(fetcher,access,signal,check=()=>{}) {
    this.fetcher=fetcher;
    this.access=access;
    this.signal=signal;
    this.check=check;
    this.sequence=0;
  }
  async rpc(method,params,notify=false) {
    const id=notify?undefined:++this.sequence;
    const headers={Authorization:'Bearer '+this.access,'Content-Type':'application/json',Accept:'application/json, text/event-stream'};
    if (this.session) headers['Mcp-Session-Id']=this.session;
    if (this.version) headers['MCP-Protocol-Version']=this.version;
    this.signal.throwIfAborted();
    this.check();
    let response,reply;
    try {
      response=await this.fetcher(resource,{method:'POST',headers,redirect:'error',
        signal:AbortSignal.any([this.signal,AbortSignal.timeout(60000)]),
        body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
      if (response.ok && !notify) reply=await readReply(response,id);
      else await response.body?.cancel();
    } catch {
      this.signal.throwIfAborted();
      throw Error('Нет подтверждения от Tripo Studio. Проверьте задание по idempotency_key. Не создавайте его повторно.');
    }
    if ([401,403].includes(response.status)) throw denied(reconnect);
    if (response.status===402) throw denied(noCredits);
    if (!response.ok) throw Error('Tripo Studio · HTTP '+response.status+'. Платный API не используется.');
    if (notify) return;
    if (reply?.id!==id || !reply.result || reply.result.isError) throw failure(reply);
    if (method==='initialize') this.session=response.headers.get('mcp-session-id');
    return reply.result;
  }
  async discover() {
    const hello=await this.rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'MinionHub',version:'1.4.0'}});
    if (!hello.capabilities?.tools || !hello.protocolVersion) throw Error('Сервер Tripo Studio не предоставил инструменты MCP.');
    this.version=hello.protocolVersion;
    await this.rpc('notifications/initialized',{},true);
    this.tools=new Map();
    let cursor;
    for (let page=0;page<20;page++) {
      const result=await this.rpc('tools/list',{cursor});
      for (const tool of result.tools || []) this.tools.set(tool.name,tool);
      cursor=result.nextCursor;
      if (!cursor) break;
    }
    if (!this.tools.has('tripo_text_to_model') && !this.tools.has('tripo_image_to_model'))
      throw Error('Генерация моделей недоступна для этого аккаунта Tripo Studio.');
    return this;
  }
  async call(name,args) {
    if (!this.tools.has(name)) throw Error('Инструмент недоступен в Tripo Studio.');
    const result=await this.rpc('tools/call',{name,arguments:args});
    const text=result.content?.filter(c=>c.type==='text').map(c=>c.text).join('\n');
    let value=result.structuredContent;
    if (!value && text) {
      try { value=JSON.parse(text); } catch { value={message:text}; }
    }
    if (!value || value.error || value.success===false || /not enough credits|insufficient credits/i.test(text)) throw failure(value || text);
    return value;
  }
}

module.exports={login,refresh,StudioClient};
