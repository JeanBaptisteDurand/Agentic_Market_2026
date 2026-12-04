/**
 * The skill page's votes line after a `ReceiptVotes` redeploy (polish4): the indexer says how many
 * earlier deployments' votes it counts (`votes.replacedDeployments`), and the line says the votes
 * contract was replaced. Nothing is said without a redeploy, or from an older indexer.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SkillDetailSchema } from "@am/api/schemas";
import { demoSkillDetail } from "../src/api/demo.ts";
import { SkillView } from "../src/pages/Skill.tsx";

const withVotes = (replacedDeployments: number | undefined) =>
  SkillDetailSchema.parse({ ...demoSkillDetail, votes: { ...demoSkillDetail.votes, ...(replacedDeployments === undefined ? {} : { replacedDeployments }) } });

describe("the skill page's votes line after a redeploy of the votes contract", () => {
  it("says the votes of the replaced deployment count too, each receipt once", () => {
    const one = render(<SkillView skill={withVotes(1)} />);
    expect(one.container.textContent).toContain("The votes contract was redeployed: the votes cast on the deployment it replaced count too, each receipt once.");
    one.unmount();
    const two = render(<SkillView skill={withVotes(2)} />);
    expect(two.container.textContent).toContain("the votes cast on the 2 deployments it replaced count too");
    two.unmount();
  });

  it("says nothing without a redeploy, or from an indexer that does not tell", () => {
    for (const n of [0, undefined]) {
      const view = render(<SkillView skill={withVotes(n)} />);
      expect(view.container.textContent).not.toContain("redeployed");
      view.unmount();
    }
  });
});
