import {NextResponse} from 'next/server';
import {isApiRequestAllowed} from '@/lib/request-security';
import {canUserAccessSession} from '@/lib/web-session-access';
import {isAnyAuthEnabled,resolveRequestWebUser} from '@/lib/web-users';
import {getPromptOwnershipProof,validPromptRequestId} from '@/lib/prompt-delivery';
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}) {
 const reply=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{'Cache-Control':'no-store'}});
 if(!isApiRequestAllowed(request))return reply({error:'untrusted_request'},403);
 if(!isAnyAuthEnabled())return reply({error:'proof_auth_unavailable'},503);
 const user=resolveRequestWebUser(request);
 if(!user)return reply({error:'authentication_required'},401);
 const {id}=await params,requestId=new URL(request.url).searchParams.get('requestId');
 if(!id?.trim()||!validPromptRequestId(requestId))return reply({error:'invalid_identity'},400);
 if(!(await canUserAccessSession(id,user)))return reply({error:'forbidden'},403);
 const p=getPromptOwnershipProof(id,requestId);if(!p)return reply({state:'unknown'});
 return reply({state:'snapshot',server:p.server,epoch:p.epoch,session:p.session,revision:p.rev,entries:[p]});
}
