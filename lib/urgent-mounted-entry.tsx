import React from 'react';
import {createRoot} from 'react-dom/client';
import {useAgentSession} from '../hooks/useAgentSession';
import {ChatWindow} from '../components/ChatWindow';
import {I18nProvider} from '../hooks/useI18n';
import * as store from './prompt-submissions';
import * as drafts from './draft-store';
const w=window as any; w.store=store;w.drafts=drafts;w.restores=[];
let root:any;
function Harness(){const api=useAgentSession({session:{id:'current',cwd:'/synthetic',name:'Synthetic'} as any,newSessionCwd:null,newSessionDraftKey:null,});w.api=api;return <div data-mounted="true">{api.currentPromptSessionId}</div>}
w.mountUI=(isNew=false)=>{root=createRoot(document.getElementById('root')!);root.render(<I18nProvider><ChatWindow chatInputRef={React.createRef<any>()} session={isNew?null:{id:'current',cwd:'/synthetic',name:'Synthetic'} as any} newSessionCwd={isNew?'/synthetic':null} newSessionDraftKey={isNew?'synthetic-draft':null}/></I18nProvider>)};
w.mount=()=>{root=createRoot(document.getElementById('root')!);root.render(<Harness/>)};
w.unmount=()=>root?.unmount();w.ready=store.waitForPromptSubmissionRestore();
