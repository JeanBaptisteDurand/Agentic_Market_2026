# Agent run logs

One file per coding-agent run: `<date>-<agent>.md` (one file per run avoids merge conflicts).

Each log says:
- **what** the agent was asked to do (the prompt, or a link to it), and on which branch;
- **files written** (paths);
- **tests run** and their result;
- **what blocked it**, and what a team member must check or decide.

Logs never contain a key, a token, or a keyed URL.
