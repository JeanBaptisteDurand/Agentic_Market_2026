// Onglet « Private AI » (/inference) : utiliser notre IA privée depuis son agent (spec S3 § 1). La passerelle telle que
// Hedera la voit maintenant, l'installation en une commande, les réglages à la main d'OpenCode et de Claude Code, ce
// que le pont vérifie. Porté de web/src/pages/Inference.tsx, au dessin de Florent.
import type { TabProps } from "../types";
import { CodeBlock, Ext, Gate, Notice, Panel, When, usePolled } from "../kit";
import { loadMachines } from "../machines";
import { BRAND, CLI_FROM_CLONE, CLI_PUBLISHED, cliCommand, cliRelease } from "@/lib/brand";
import { UnpublishedNote } from "@/components/Unpublished";

const cli = BRAND.name;

/** Le pont répond 401 sans son jeton local : `init` le garde dans un fichier 0600 ; OpenCode le lit par référence. */
export const TOKEN_FILE = `~/.config/${cli}/bridge-token`;

/** La commande du serveur MCP dans les réglages d'OpenCode : depuis un clone, ou à version exacte une fois publié. */
export function mcpCommandJson(version: string | null = cliRelease()): string {
  return version === null ? `["node", "<your clone>/${CLI_FROM_CLONE}", "mcp"]` : `["npx", "--yes", "${cli}@${version}", "mcp"]`;
}

export const OPENCODE = `{
  "providers": {
    "${cli}": {
      "name": "${BRAND.displayName} (sealed inference)",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "http://127.0.0.1:<port>/v1",
        "apiKey": "{file:<the absolute path of your bridge-token file>}"
      },
      "models": { "deepseek/deepseek-v4.1-flash-1017": {} }
    }
  },
  "mcp": {
    "servers": {
      "${cli}": { "type": "local", "command": ${mcpCommandJson()} }
    }
  }
}`;

// écrites par paires, pour qu'une variable vide ne passe pas pour un secret aux yeux d'un scanner
const CLAUDE_VARS: Array<[string, string]> = [
  ["ANTHROPIC_BASE_URL", "http://127.0.0.1:<port>"],
  ["ANTHROPIC_AUTH_TOKEN", "<the contents of your bridge-token file>"],
  ["ANTHROPIC_API_KEY", ""],
  ["ANTHROPIC_MODEL", "<the model you chose>"],
  ["CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY", "1"],
];
export const CLAUDE_ENV = CLAUDE_VARS.map(([n, v]) => `${n}=${v}`).join("\n");

export default function PrivateAi(_props: TabProps) {
  const machines = usePolled(loadMachines, "inference-machines");
  return (
    <div className="pf-stack">
      <div className="pf-figure" data-front-free>
        <p className="pf-big">Use our private AI from your agent</p>
        <p className="pf-lead">
          Your coding agent keeps working as usual. A small bridge on your machine checks on Hedera that the gateway is a verified enclave before it sends a single byte,
          encrypts the request for that enclave only, and pays per call in USDC.
        </p>
      </div>

      <Panel title="The gateway, as Hedera sees it now" id="pf-ai-gateway">
        <Gate polled={machines} what="the gateway">
          {(data) => {
            const g = data.machines.find((m) => m.role === "inference" && m.verified);
            return g ? (
              <p className="pf-line">
                <span className="pf-chip pf-chip-proof">Verified now</span>{" "}
                The gateway {g.account ? <Ext href={`https://hashscan.io/testnet/account/${g.account}`}>{g.account}</Ext> : null} is verified on Hedera; its admission ends{" "}
                <When iso={g.expiresAt} relativeOnly />. <Ext href={g.admissionLink}>Its admission on HashScan</Ext>
              </p>
            ) : (
              <Notice tone="caution" title="No gateway is verified right now"><p>The bridge would refuse to send anything.</p></Notice>
            );
          }}
        </Gate>
      </Panel>

      <Panel title="The quick way" id="pf-ai-quick">
        <p className="pf-line">One command sets up the bridge, a wallet with daily caps, OpenCode and Claude Code. It prints what it changes.</p>
        {!CLI_PUBLISHED && <UnpublishedNote className="pf-soft" />}
        <CodeBlock text={cliCommand("init")} name="The init command" copyLabel="Copy the command" />
        <p className="pf-line">Then start the bridge, and use your agent as usual:</p>
        <CodeBlock text={cliCommand("up")} name="The command that starts the bridge" copyLabel="Copy the command" />
      </Panel>

      <div className="pf-two">
        <Panel title="OpenCode, by hand" id="pf-ai-opencode">
          <p className="pf-line">
            In <code>opencode.json</code> (OpenCode 2), with the port the bridge printed. OpenCode 1 uses an older format: let <code>init</code> write it.
          </p>
          <p className="pf-line">
            The bridge answers only calls that carry its local token. <code>init</code> keeps that token in a file only you can read, by default <code>{TOKEN_FILE}</code>; OpenCode
            reads it from there, so write that file's full path (no <code>~</code>) in <code>apiKey</code>, and never paste the token itself.
          </p>
          <CodeBlock text={OPENCODE} name="The OpenCode settings" copyLabel="Copy the settings" />
        </Panel>
        <Panel title="Claude Code, by hand" id="pf-ai-claude">
          <p className="pf-line">Launch Claude Code through the bridge with one command:</p>
          <CodeBlock text={cliCommand("claude")} name="The command that launches Claude Code through the bridge" copyLabel="Copy the command" />
          <p className="pf-line">
            It sets these variables for that session only, and reads the token from <code>{TOKEN_FILE}</code> itself; your global settings are not touched:
          </p>
          <CodeBlock text={CLAUDE_ENV} name="The variables for Claude Code" copyLabel="Copy the variables" />
        </Panel>
      </div>

      <Panel title="What the bridge checks" id="pf-ai-checks">
        <ul className="pf-bullets">
          <li>The gateway's key is admitted on Hedera for inference, read from the chain at the first call and again at least every 10 minutes. If not, nothing is sent.</li>
          <li>The gateway's own check of the GPU provider is valid. If not, the gateway sends nothing on.</li>
          <li>The address it is asked to pay is the gateway's own account, admitted on Hedera. A swapped address is refused before anything is signed.</li>
          <li>Each answer comes with a receipt signed by the admitted key; each receipt is a line on the gateway's books on Hedera.</li>
          <li>Your wallet keeps its caps per call and per day; the bridge refuses to sign beyond them.</li>
        </ul>
      </Panel>
    </div>
  );
}
