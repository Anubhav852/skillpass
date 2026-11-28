import { QRCodeSVG } from "qrcode.react";

// The QR holds only a link with the unguessable certificate number. No personal data.
export default function CertQr({ number }: { number: string }) {
  return (
    <div className="inline-block bg-white p-2">
      <QRCodeSVG value={`${window.location.origin}/verify/${number}`} size={150} />
      <p className="text-center text-xs">Scan to verify</p>
    </div>
  );
}
