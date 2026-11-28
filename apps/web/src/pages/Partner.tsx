import { Empty } from "../components/Notice";

// Demo page for the partner API. The real calls are added with the certificate service.
export function Partner() {
  return (
    <div>
      <h1 className="text-xl font-semibold">Partner job portal</h1>
      <p className="mt-1 text-sm text-slate-600">
        Paste a partner API key and verify up to 1,000 certificate numbers per request.
      </p>
      <label htmlFor="key" className="mt-4 block text-sm font-medium">
        API key
      </label>
      <input id="key" className="mt-1 w-full rounded border border-slate-300 p-2" placeholder="Partner API key" disabled />
      <label htmlFor="numbers" className="mt-4 block text-sm font-medium">
        Certificate numbers (one per line)
      </label>
      <textarea id="numbers" rows={5} className="mt-1 w-full rounded border border-slate-300 p-2" disabled />
      <div className="mt-6">
        <Empty>Not connected yet. The partner API is added with the certificate service.</Empty>
      </div>
    </div>
  );
}
