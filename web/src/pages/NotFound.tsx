import { PageTitle } from "../components/ui.tsx";
import { Link } from "../router.tsx";

export function NotFoundPage() {
  return (
    <div>
      <PageTitle lead="This address is not a page of this site.">Nothing here</PageTitle>
      <p>
        Start from <a href="/">the home page</a>, or <Link to="/proofs">the machines verified on Hedera</Link>.
      </p>
    </div>
  );
}
