import { Empty } from "../components/Notice";

// No login needed. The real lookup is added with the certificate service.
export function Verify() {
  return (
    <div>
      <h1 className="text-xl font-semibold">Verify a certificate</h1>
      <p className="mt-1 text-sm text-slate-600">Enter a certificate number or scan its QR code.</p>
      <form className="mt-4 flex gap-2" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor="cert" className="sr-only">
          Certificate number
        </label>
        <input id="cert" className="flex-1 rounded border border-slate-300 p-2" placeholder="Certificate number" disabled />
        <button className="rounded bg-slate-900 px-4 text-white opacity-40" disabled>
          Verify
        </button>
      </form>
      <div className="mt-6">
        <Empty>Not connected yet. Verification is added when the certificate service is built.</Empty>
      </div>
    </div>
  );
}
