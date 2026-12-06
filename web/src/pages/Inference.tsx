/** "Use our private inference from your agent": copy-paste setup for OpenCode and Claude Code (spec S3 § 1). */
import { hashscanAccountUrl } from "@am/sdk";
import { CodeBlock, CopyButton, Gate, HashscanLink, Id, PageTitle, Section, When } from "../components/ui.tsx";
import { SITE, cliCommand, mcpCommandJson } from "../config.ts";
import { useApi, usePolled } from "../hooks.ts";

const cli = SITE.cli;

/**
 * The bridge answers 401 without its local token (red team goal 1), so a hand-written setup must give
 * it. The token lives only in a 0600 file that `init` writes; OpenCode reads it by reference
 * (`{file:…}`), so the token itself is never pasted into a config or shown on this page.
 */
export const TOKEN_FILE = `~/.config/${cli}/bridge-token`;

export const OPENCODE = `{
  "providers": {
    "${cli}": {
      "name": "${SITE.name} (sealed inference)",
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

// Written as pairs, so that an empty variable is not read as a secret by a scanner.
const CLAUDE_VARS: Array<[string, string]> = [
  ["ANTHROPIC_BASE_URL", "http://127.0.0.1:<port>"],
  ["ANTHROPIC_AUTH_TOKEN", "<the contents of your bridge-token file>"],
  ["ANTHROPIC_API_KEY", ""],
  ["ANTHROPIC_MODEL", "<the model you chose>"],
  ["CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY", "1"],
];
export const CLAUDE_ENV = CLAUDE_VARS.map(([name, value]) => `${name}=${value}`).join("\n");

function Block({ text, label, name }: { text: string; label: string; name: string }) {
  return (
    <div className="mt-2">
      <CodeBlock text={text} label={name} className="p-4 text-[0.88rem]" />
      <div className="mt-2">
        <CopyButton text={text} label={label} />
      </div>
    </div>
  );
}

export function InferencePage() {
  const api = useApi();
  const machines = usePolled(() => api.machines(), "inference-machines");
  return (
    <div>
      <PageTitle lead="Your coding agent keeps working as usual. A small bridge on your machine checks on Hedera that the gateway is a verified enclave before it sends a single byte, encrypts the request for that enclave only, and pays per call in USDC.">
        Use our private inference from your agent
      </PageTitle>

      <Section title="The gateway, as Hedera sees it now">
        <Gate polled={machines} what="the gateway">
          {(data) => {
            const gateway = data.machines.find((m) => m.role === "inference" && m.verified);
            return gateway ? (
              <p>
                The gateway {gateway.account ? <Id value={gateway.account} href={hashscanAccountUrl(gateway.account)} /> : null} is verified on Hedera; its admission ends <When iso={gateway.expiresAt} relativeOnly />.{" "}
                <HashscanLink href={gateway.admissionLink}>Its admission on HashScan</HashscanLink>
              </p>
            ) : (
              <p className="text-caution">No gateway is verified right now: the bridge would refuse to send anything.</p>
            );
          }}
        </Gate>
      </Section>

      <Section title="The quick way">
        <p>One command sets up the bridge, a wallet with daily caps, OpenCode and Claude Code. It prints what it changes.</p>
        {SITE.cliPublished ? null : (
          <p className="mt-2 text-sm text-muted">
            No npm package: our own one-line installer makes the clone and runs these; nothing of ours comes from npm. By hand: clone <a href={SITE.repoUrl}>the repository</a>, then <span className="font-mono">pnpm install</span>.
          </p>
        )}
        <Block text={cliCommand("init")} label="Copy the command" name="The init command" />
        <p className="mt-3">Then start the bridge, and use your agent as usual:</p>
        <Block text={cliCommand("up")} label="Copy the command" name="The command that starts the bridge" />
      </Section>

      <Section title="OpenCode, by hand">
        <p>
          In <span className="font-mono">opencode.json</span> (OpenCode 2), with the port the bridge printed. OpenCode 1 uses an older format: let <span className="font-mono">init</span> write it.
        </p>
        <p className="mt-2">
          The bridge answers only calls that carry its local token. <span className="font-mono">init</span> keeps that token in a file only you can read, by default{" "}
          <span className="font-mono">{TOKEN_FILE}</span>; OpenCode reads it from there, so write that file's full path (no <span className="font-mono">~</span>) in{" "}
          <span className="font-mono">apiKey</span>, and never paste the token itself.
        </p>
        <Block text={OPENCODE} label="Copy the settings" name="The OpenCode settings" />
      </Section>

      <Section title="Claude Code, by hand">
        <p>Launch Claude Code through the bridge with one command:</p>
        <Block text={cliCommand("claude")} label="Copy the command" name="The command that launches Claude Code through the bridge" />
        <p className="mt-3">
          It sets these variables for that session only, and reads the token from <span className="font-mono">{TOKEN_FILE}</span> itself; your global settings are not touched:
        </p>
        <Block text={CLAUDE_ENV} label="Copy the variables" name="The variables for Claude Code" />
      </Section>

      <Section title="What the bridge checks">
        <ul className="max-w-[70ch] list-disc space-y-2 pl-5">
          <li>The gateway's key is admitted on Hedera for inference, read from the chain at the first call and again at least every 10 minutes. If not, nothing is sent.</li>
          <li>The gateway's own check of the GPU provider is valid. If not, the gateway sends nothing on.</li>
          <li>The address it is asked to pay is the gateway's own account, admitted on Hedera. A swapped address is refused before anything is signed.</li>
          <li>Each answer comes with a receipt signed by the admitted key; each receipt is a line on the gateway's books on Hedera.</li>
          <li>Your wallet keeps its caps per call and per day; the bridge refuses to sign beyond them.</li>
        </ul>
      </Section>
    </div>
  );
}
