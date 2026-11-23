'use strict';
const {createJiti}=require('jiti');
(async()=>{
 const {createPromptDeliveryStore}=await createJiti(__filename,{tsconfigPaths:true}).import('../../lib/prompt-delivery.ts');
 const store=createPromptDeliveryStore(process.env.TEST_AGENT_DIR),sid=process.env.TEST_SESSION,request=process.env.TEST_REQUEST;
 store.receipt(sid,request);process.send({phase:'ready'});
 process.on('message',async m=>{
  if(m!=='go')return;
  try{let calls=0;await store.run(sid,request,{message:process.env.TEST_MESSAGE},async()=>{
   calls++;if(process.env.TEST_GATE==='true'){process.send({phase:'executing'});await new Promise(()=>{})}
  });process.send({phase:'done',calls,status:store.receipt(sid,request).status})}
  catch(e){process.send({phase:'error',message:e.message})}
  finally{process.disconnect()}
 });
})().catch(e=>{process.send?.({phase:'error',message:e.message});process.exitCode=1});
