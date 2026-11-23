/** UI capability hint only. The native bridge rechecks the actual owner/revision at execution. */
export function nativeThinkingSettingsReady(statuses:ReadonlyArray<{key:string;text:string}>,sessionId:string|null|undefined):boolean {
 if(!sessionId)return false;
 try {const status=statuses.find(row=>row.key==="composer-modes");if(!status)return false;
 const value=JSON.parse(status.text)?.nativeSettings;
 return value?.version===1 && value.sessionId===sessionId && (value.mode==="legacy-server-validated" || (value.mode==="snapshot-required" && value.ready===true));
 }catch{return false;}
}
