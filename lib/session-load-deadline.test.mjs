import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {createSessionLoadDeadline,SESSION_LOAD_TIMEOUT_MS} from './session-load-deadline.ts';

const untilAbort = signal => new Promise(resolve => {
  if (signal.aborted) resolve(signal.reason);
  else signal.addEventListener('abort', () => resolve(signal.reason), {once:true});
});
test('deadline bounds a history read even when a caller signal is supplied', async () => {
  const caller=new AbortController(),d=createSessionLoadDeadline(caller.signal,30);
  try {const reason=await untilAbort(d.signal);assert.equal(reason.name,'TimeoutError');assert.equal(d.timedOut(),true);assert.equal(d.callerAborted(),false);assert.equal(caller.signal.aborted,false)}finally{d.dispose()}
});
test('caller cancellation wins over a later timeout and does not become a timeout', async () => {
  const caller=new AbortController(),d=createSessionLoadDeadline(caller.signal,30),reason=new Error('caller stopped');
  try {caller.abort(reason);assert.equal(await untilAbort(d.signal),reason);await new Promise(r=>setTimeout(r,35));assert.equal(d.timedOut(),false);assert.equal(d.callerAborted(),true)}finally{d.dispose()}
});
test('later caller abort cannot rewrite the first timeout reason', async () => {
  const caller=new AbortController(),d=createSessionLoadDeadline(caller.signal,25);
  try {const reason=await untilAbort(d.signal);caller.abort(new Error('late caller abort'));assert.equal(reason.name,'TimeoutError');assert.equal(d.timedOut(),true);assert.equal(d.callerAborted(),false)}finally{d.dispose()}
});
test('disposing a completed read clears its timer and does not abort the caller', async () => {
  const caller=new AbortController(),d=createSessionLoadDeadline(caller.signal,25);d.dispose();await new Promise(r=>setTimeout(r,30));assert.equal(d.signal.aborted,false);assert.equal(caller.signal.aborted,false);assert.equal(SESSION_LOAD_TIMEOUT_MS,15000);
});
test('waitFor bounds a promise that ignores abort and consumes its late rejection', async () => {
  const d=createSessionLoadDeadline(undefined,10);let reject;
  const pending=new Promise((_,no)=>{reject=no;});
  try {
    await assert.rejects(d.waitFor(pending),e=>e===d.signal.reason&&e.name==='TimeoutError');
    assert.equal(d.timedOut(),true);assert.equal(getEventListeners(d.signal,'abort').length,0);
    reject(new Error('late network rejection'));await new Promise(r=>setImmediate(r));
  } finally { d.dispose(); }
});
test('waitFor removes its abort listener after a timely result', async () => {
  const d=createSessionLoadDeadline();const value={};
  try { assert.equal(await d.waitFor(Promise.resolve(value)),value);assert.equal(getEventListeners(d.signal,'abort').length,0);assert.equal(d.signal.aborted,false); }
  finally { d.dispose(); }
});
