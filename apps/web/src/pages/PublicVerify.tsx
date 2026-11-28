import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import jsQR from "jsqr";
import { api } from "../lib/api";
import { Async, btn, btn2, card } from "../lib/ui";

const codeFrom = (text: string) => text.trim().split("/").pop() ?? "";

function Result({ code }: { code: string }) {
  const q = useQuery({
    queryKey: ["verify", code],
    queryFn: () => api<Record<string, unknown>>("cert", `/verify/${encodeURIComponent(code)}`, { auth: false, okStatuses: [404] }),
  });
  return (
    <Async q={q}>
      {(d) => (
        <div className={`${card} space-y-1 text-sm`}>
          <p className="text-lg font-semibold">{String(d.status ?? "UNKNOWN")}</p>
          {Object.entries(d).filter(([k]) => k !== "status").map(([k, v]) => (
            <p key={k}><span className="text-slate-600">{k}:</span> {typeof v === "object" ? JSON.stringify(v) : String(v)}</p>
          ))}
        </div>
      )}
    </Async>
  );
}

export default function PublicVerify() {
  const { code } = useParams();
  const nav = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const [scanning, setScanning] = useState(false);
  const [msg, setMsg] = useState("");

  function found(text: string) {
    const c = codeFrom(text);
    if (c) nav(`/verify/${c}`);
  }

  useEffect(() => {
    if (!scanning) return;
    let stop = false;
    let stream: MediaStream | undefined;
    const canvas = document.createElement("canvas");
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const tick = () => {
          if (stop) return;
          if (v.videoWidth) {
            canvas.width = v.videoWidth; canvas.height = v.videoHeight;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(v, 0, 0);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const r = jsQR(img.data, img.width, img.height);
            if (r) { setScanning(false); found(r.data); return; }
          }
          requestAnimationFrame(tick);
        };
        tick();
      } catch { setMsg("Camera not available. Upload a picture of the QR code instead."); setScanning(false); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);

  function fromImage(file: File) {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height);
      const r = jsQR(d.data, d.width, d.height);
      if (r) { setMsg(""); found(r.data); } else setMsg("No QR code found in that picture.");
    };
    img.src = URL.createObjectURL(file);
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">Verify a certificate</h1>
      <p className="text-sm text-slate-600">Scan the QR code on the certificate. No login needed.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button className={btn} onClick={() => { setMsg(""); setScanning(!scanning); }}>{scanning ? "Stop camera" : "Scan with camera"}</button>
        <label className={`${btn2} cursor-pointer`}>
          Upload QR picture
          <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && fromImage(e.target.files[0])} />
        </label>
      </div>
      {msg && <p role="alert" className="text-sm text-red-700">{msg}</p>}
      {scanning && <video ref={video} className="max-w-sm rounded border" muted playsInline />}
      {code && <Result code={code} />}
    </div>
  );
}
