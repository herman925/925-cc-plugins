import {PUBLIC_OPERATIONS,BROKERED_PUBLIC_OPERATIONS} from '../public-operations.mjs';
import {createNativeRpc,withNativeRuntime} from './native-runtime.mjs';
import { mediateOperation } from './native-broker.mjs';
import {BOT_OPERATIONS} from '../public-operations.mjs';
import {mediateBot} from './bot-operations.mjs';
import {ensureDispatchDepth,nativeDispatchDepth} from './dispatch-depth.mjs';
const SLOT = Symbol.for('herman925.team-orchestrator.adapter');
const KEY = 'herman925.team-orchestrator';
const CHANNEL = 'workspace.readContext';
export function inspectAdapterContract(electron) {
  const ipc=electron.ipcMain;
  if(!(ipc?._invokeHandlers instanceof Map)||typeof ipc.handle!=='function'||typeof ipc.removeHandler!=='function')
    throw Object.assign(Error('Orca no longer exposes the required Electron plugin transport.'),{code:'plugin_transport_incompatible'});
  const required=['plugins:readPanelEntry','plugins:panelAction','plugins:invokeCommand','plugins:setEnabled','plugins:remove','runtime:call','session:get'];
  const missing=required.filter(name=>typeof ipc._invokeHandlers.get(name)!=='function');
  if(missing.length)throw Object.assign(Error(`Orca is missing required plugin interfaces: ${missing.join(', ')}.`),{code:'plugin_transport_incompatible'});
  return {verification:'handler-contract',handlers:required};
}
export async function installAdapter(electron, { version, identity, internalKey }) {
  const ipc = electron.ipcMain;
  const handlers = ipc?._invokeHandlers;
  if (!(handlers instanceof Map)) throw new Error('This Electron build has no compatible IPC handler registry.');
  const existing = globalThis[SLOT];
  if (existing?.identity === identity && existing.internalKey === internalKey && existing.isCurrent()) { return { ready: true, version, reused: true }; }
  existing?.restore();
  const names = ['plugins:readPanelEntry', 'plugins:panelAction', 'plugins:invokeCommand'];
  const originals = new Map(names.map(name => [name, handlers.get(name)]));
  if ([...originals.values()].some(handler => typeof handler !== 'function')) throw new Error('Orca plugin IPC handlers are not ready or compatible.');
  const isMainFrame = event => Boolean(event?.senderFrame && event.senderFrame === event.sender?.mainFrame && !event.sender?.isDestroyed?.());
  const leases = new Map();
  const wrappers = new Map();
  const wrap = (name, fn) => { wrappers.set(name, fn); ipc.removeHandler(name); ipc.handle(name, fn); };
  wrap(names[0], async (event, args) => {
    if (!isMainFrame(event)) throw new Error('Team Orchestrator requires a live main-frame IPC event.');
    const entry = await originals.get(names[0])(event, args);
    if (args?.pluginKey === KEY && args.panelId === 'team' && entry?.sessionToken) {
      for (const [token, owner] of leases) if (owner === event.sender.id) leases.delete(token);
      if (leases.size >= 128) leases.delete(leases.keys().next().value);
      leases.set(entry.sessionToken, event.sender.id);
    }
    return entry;
  });
  wrap(names[1], async (event, call) => {
    if (call?.action !== CHANNEL || !call.params?.teamWorker) return originals.get(names[1])(event, call);
    if (!isMainFrame(event)) return { ok: false, code: 'invalid_request', error: 'Main-frame IPC is required.' };
    // Existing panels are rebound only using this actual IPC event; never manufacture a sender.
    if (leases.get(call.sessionToken) !== event.sender.id) {
      try { await wrappers.get(names[0])(event, { pluginKey: KEY, panelId: 'team' }); } catch {}
    }
    if (leases.get(call.sessionToken) !== event.sender.id) return { ok: false, code: 'invalid_request', error: 'This panel is not bound to Team Orchestrator.' };
    // Reuse Orca's current session, consent, manifest, owner and rate checks on every invocation.
    const gate = await originals.get(names[1])(event, { ...call, params: {} });
    if (!gate.ok) return gate;
    try {
      const message = call.params.teamWorker;
      if (message.protocol !== 1 || typeof message.nonce !== 'string' || !message.nonce || message.nonce.length > 128 || !['team.control', 'team.initialise'].includes(message.commandId) || Buffer.byteLength(JSON.stringify(message)) > 60000) return { ok: false, code: 'invalid_params', error: 'Invalid worker command envelope.' };
      if (message.commandId === 'team.control' && !PUBLIC_OPERATIONS.includes(message.args?.op)) return { ok: false, code: 'invalid_params', error: 'Unknown worker operation.' };
      if (Object.keys(message.args ?? {}).some(key => !['op', 'params', 'workspaceId'].includes(key))) throw Error('Invalid public worker arguments.');
      if (message.commandId === 'team.control' && BROKERED_PUBLIC_OPERATIONS.includes(message.args?.op)) {
        if (!internalKey) throw Error('Native broker authority is unavailable; initialise the adapter again.');
        const invoke = args => originals.get(names[2])(event, { pluginKey: KEY, commandId: 'team.control', args: { ...args, internalKey } });
        const runtime = handlers.get('runtime:call');
        if (typeof runtime !== 'function') throw Error('The pinned runtime channel is unavailable.');
        const current = () => {
          if (!isMainFrame(event) || leases.get(call.sessionToken) !== event.sender.id || handlers.get('runtime:call') !== runtime || ![...wrappers].every(([name, handler]) => handlers.get(name) === handler)) throw Object.assign(Error('Native broker authority expired.'), { code: 'authority_expired', authority: true });
        };
        const authority = async () => {
          current();
          const gate = await originals.get(names[1])(event, { ...call, params: {} });
          if (!gate.ok) throw Object.assign(Error(gate.error || 'Native broker authority was refused.'), { code: gate.code ?? 'permission_denied', authority: true });
          current();
        };
        const rpc = async (method, params) => {
          await authority();
          const response = await runtime(event, { method, ...(params === undefined ? {} : { params }) });
          if (!response?.ok) throw Object.assign(Error(response?.error?.message || 'Native operation unavailable.'), { code: response?.error?.code ?? 'host_unavailable' });
          return response.result;
        };
        if(BOT_OPERATIONS.includes(message.args.op)){
          const list=handlers.get('runtimeEnvironments:list'), remote=handlers.get('runtimeEnvironments:call');
          const botGate=async method=>{
            if(['agentSession.send','agentSession.reveal'].includes(method))await authority();
            else current();
          };
          const local=async(method,params)=>{
            await botGate(method);
            const response=await runtime(event,{method,...(params===undefined?{}:{params})});
            current();
            if(!response?.ok)throw Error(response?.error?.message || 'Native bot operation unavailable.');
            return response.result;
          };
          const environments=async()=>{
            current();
            if(!list || handlers.get('runtimeEnvironments:list')!==list) throw Error('Paired-server discovery is unavailable.');
            return list(event);
          };
          const serverEpochs=new Map();
          const paired=async(bot,method,params)=>{
            await botGate(method);
            if(!remote || handlers.get('runtimeEnvironments:call')!==remote) throw Error('Paired-server RPC is unavailable.');
            const epoch=serverEpochs.get(bot.environmentId);
            if(['agentSession.send','agentSession.reveal'].includes(method) && !epoch) throw Error('The paired server has no verified runtime epoch.');
            const response=await remote(event,{selector:bot.environmentId,expectedEnvironmentPairingRevision:bot.pairingRevision,...(epoch?{expectedEnvironmentRuntimeId:epoch}:{}),method,params});
            current();
            if(!response?.ok) throw Error(response?.error?.message || 'The paired server is disconnected.');
            if(method==='status.get' && response.result?.runtimeId) serverEpochs.set(bot.environmentId,response.result.runtimeId);
            return response.result;
          };
          const value=await mediateBot({op:message.args.op,input:message.args.params,invoke,rpc:local,paired,environments,authority});
          await authority();
          return {ok:true,value};
        }
        if(message.args.op==='stopMember'||message.args.op==='recoverStop'){
          const command=async(op,params)=>{const response=await invoke({op,params});if(response?.ok===false)throw Error(response.error?.message??response.error??'Stop command refused.');return response;};
          await authority();const saved=await command(message.args.op==='recoverStop'?'_stopRecover':'_stopPrepare',message.args.params);
          await authority();const plan=message.args.op==='recoverStop'?saved.plan:await command('_stopValidate',{requestId:saved.requestId});
          if(plan){
            const socketRpc=createNativeRpc({userData:electron.app.getPath('userData'),parentPid:process.pid,consent:authority});
            let receipt,error;try{receipt=await withNativeRuntime(socketRpc,plan.runtimeId,async()=>{
              if(plan.executionHostId?.startsWith('ssh:')){const state=(await socketRpc('ssh.getState',{targetId:decodeURIComponent(plan.executionHostId.slice(4))}))?.state;if(state?.status!=='connected'||state.connectionGeneration!==plan.hostGeneration)throw Error('Stop execution host changed before submission; reconcile the saved intent.');}
              if(plan.terminalIdentity){const expected=plan.terminalIdentity,shown=(await socketRpc('terminal.show',{terminal:expected.handle}))?.terminal;if(shown?.handle!==expected.handle||shown.incarnationId!==expected.incarnationId||shown.ptyId!==expected.ptyId||`${shown.tabId}:${shown.leafId}`!==expected.paneKey||shown.worktreeId!==expected.workspaceId||shown.executionHostId!==plan.executionHostId)throw Error('Exact terminal identity changed before stop submission.');}
              const receipt=await socketRpc(plan.method,plan.params,plan.envelope);
              if(plan.executionHostId?.startsWith('ssh:')){const state=(await socketRpc('ssh.getState',{targetId:decodeURIComponent(plan.executionHostId.slice(4))}))?.state;if(state?.status!=='connected'||state.connectionGeneration!==plan.hostGeneration)throw Error('Stop execution host changed before receipt verification; reconcile the saved intent.');}
              return receipt;
            });}catch(failure){error={message:failure.message,code:failure.code,native:failure.native===true};}
            // Native effects may have happened. Durable submitted intent survives a revoked settle.
            await authority();await command('_stopSettle',{requestId:saved.requestId,receipt,error});
          }
          await authority();return {ok:true,value:await command('load',{})};
        }
        const ensureDepth=async plan=>{
          const get=handlers.get('settings:get'),set=handlers.get('settings:set');
          const currentSettings=()=>{current();if(handlers.get('settings:get')!==get||handlers.get('settings:set')!==set)throw Error('Native settings authority changed.');};
          const result=await ensureDispatchDepth(plan,{authority,getSettings:typeof get==='function'?()=>{currentSettings();return get(event);}:undefined,setSettings:typeof set==='function'?params=>{currentSettings();return set(event,params);}:undefined});
          if(result.adjusted){
            await authority();currentSettings();
            const observed=nativeDispatchDepth(get(event));
            if(observed<plan.requiredDepth)throw Error('Native dispatch depth changed before launch.');
            // Native settings:set excludes its origin renderer from broadcasts;
            // this plugin, unlike the native Settings form, cannot update its store.
            event.sender.send?.('settings:changed',{nestedWorkerMaxDepth:observed});
            result.observedDepth=observed;
          }
          return result;
        };
        return await mediateOperation({ op: message.args.op, input: message.args.params, invoke, rpc, authority, ensureDepth });
      }
      // CLI "active" means cwd; capture desktop selection without exposing its paths to HTML.
      let workspaceId;
      if (message.args?.op === 'context' && !message.args?.params?.teamId) {
        const session = handlers.get('session:get');
        if (typeof session !== 'function') throw new Error('Orca has no compatible desktop workspace selection handler.');
        workspaceId = (await session(event))?.activeWorktreeId;
        if (typeof workspaceId !== 'string' || !workspaceId) throw new Error('Open the intended workspace first.');
      }
      const value = await originals.get(names[2])(event, { pluginKey: KEY, commandId: message.commandId, args: { ...message.args, workspaceId, nonce: message.nonce } });
      return { ok: true, value };
    } catch (error) { return { ok: false, code: error.code ?? 'action_failed', error: String(error.message ?? error).slice(0, 1500) }; }
  });
  const restore = () => {
    for (const [name, wrapper] of wrappers) if (handlers.get(name) === wrapper) { ipc.removeHandler(name); ipc.handle(name, originals.get(name)); }
    leases.clear();
    if (globalThis[SLOT]?.identity === identity) delete globalThis[SLOT];
  };
  for (const name of ['plugins:setEnabled', 'plugins:remove']) {
    const original = handlers.get(name);
    if (typeof original !== 'function') continue;
    originals.set(name, original);
    wrap(name, async (event, args) => {
      const result = await original(event, args);
      if (args?.pluginKey === KEY && (name === 'plugins:remove' || args.enabled === false)) restore();
      return result;
    });
  }
  globalThis[SLOT] = { identity, internalKey, restore, isCurrent: () => [...wrappers].every(([name, handler]) => handlers.get(name) === handler) };
  return { ready: true, version, reused: false };
}
