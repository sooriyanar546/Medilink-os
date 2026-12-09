export default function KioskPage() {
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
      <div>
        <h1 style={{ fontSize: 28, fontWeight: 700 }}>Please check in at the front desk</h1>
        <p style={{ marginTop: 12, opacity: 0.7 }}>Show your appointment QR code (from the patient app) to the receptionist.</p>
      </div>
    </main>
  );
}
