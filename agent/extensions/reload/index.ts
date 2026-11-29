// Reload: an agent's edits to the shared extensions, skills and prompt take effect, for every agent (they all load
// the same ones). The tool only asks; when this agent's turn has ended, the host reloads everyone (host.reloadAll:
// pi's session.reload(), the conversations stay; an agent still working reloads when its own turn ends).
// Not pi's reload-runtime.ts example: its pi.sendUserMessage("/reload-runtime") reaches the model as text in 1.4.0
// (expandPromptTemplates defaults to false), and the model kept calling the tool again.
// No process restart, so no start.sh (a rollback: the version extension, which reloads every agent).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "reload", label: "Reload", description: "Load the edited extensions, skills and prompt again, for every agent, when your turn ends.",
    parameters: Type.Object({ reason: Type.String() }),
    async execute(_id, a) {
      const host = (globalThis as any).chalky, name = pi.getSessionName();
      host.reloadAllAfterTurn.add(name);
      host.shared.set(`reload-reason ${name}`, a.reason);  // the version extension's commit message for this turn
      return { content: [{ type: "text", text: "Reload scheduled for when your turn ends. End your turn now; don't call reload again." }],
               details: undefined };
    },
  });
}
