import Link from "next/link";

export default function DevelopersPage() {
  return (
    <div className="mgr-card">
      <h2>API keys</h2>
      <p className="mgr-empty">
        Partner API keys (and the availability feed they unlock) are managed with the rest of the integrations on{" "}
        <Link href="/manager/settings/integrations">Settings → Marketing &amp; tracking</Link>. There is no other
        public API; optional service credentials (Stripe, Twilio) live server-side in environment variables and
        are never exposed to the browser.
      </p>
    </div>
  );
}
