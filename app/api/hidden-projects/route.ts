import { mkdirSync } from "node:fs";
import { readHiddenProjects, setHiddenProject } from "@/lib/hidden-projects-store";
import { getMemberStateDir } from "@/lib/member-ui-state";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({error: "请求来源不受信任"}, {status: 403, headers});
  const user = resolveRequestWebUser(request);
  try {
    const agentDir = user && user.role === "member" ? getMemberStateDir(user.username) : undefined;
    return Response.json({projects: readHiddenProjects(agentDir)}, {headers});
  }
  catch { return Response.json({error: "隐藏项目读取失败"}, {status: 500, headers}); }
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({error: "请求来源不受信任"}, {status: 403, headers});
  if (!hasJsonContentType(request)) return Response.json({error: "请使用 JSON 配置"}, {status: 415, headers});
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(k => k !== "project" && k !== "hidden")) throw new TypeError("参数无效");
    const {project, hidden} = body as {project: unknown; hidden: unknown};
    const user = resolveRequestWebUser(request);
    let agentDir: string | undefined;
    if (user && user.role === "member") {
      agentDir = getMemberStateDir(user.username);
      mkdirSync(agentDir, { recursive: true });
    }
    return Response.json({projects: await setHiddenProject(project, hidden, agentDir)}, {headers});
  } catch (error) {
    return Response.json({error: error instanceof TypeError || error instanceof SyntaxError ? "隐藏项目参数无效" : "隐藏项目保存失败，请刷新后核对"}, {status: error instanceof TypeError || error instanceof SyntaxError ? 400 : 500, headers});
  }
}
