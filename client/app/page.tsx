import Link from "next/link";

export default function Home() {
  return (
    <main>
      <section className="hero band">
        <div>
          <h1>Send people the short way</h1>
          <p>Turn a long address into a short link. Change where it leads, pause it, or see how often it is used.</p>
          <p className="actions">
            <Link className="button primary" href="/register">Create an account</Link>
            <Link className="button" href="/scale-lab">Explore Scale Lab</Link>
          </p>
        </div>
        <Sign />
      </section>
      <section className="band facts">
        <div><h2>Change it later</h2><p>Links use temporary redirects, so visitors always follow your latest destination.</p></div>
        <div><h2>Count without tracking</h2><p>We count clicks, device types and referring sites. We never store IP addresses.</p></div>
        <div><h2>See how it scales</h2><p>Scale Lab simulates shards, hot links and failing servers in your browser.</p></div>
      </section>
    </main>
  );
}

/** A detour sign: the long road on the left, the short one on the right. */
function Sign() {
  return (
    <svg className="sign" viewBox="0 0 560 420" role="img" aria-label="A road sign showing a long web address turning into a short link">
      <defs>
        <linearGradient id="post" x1="0" x2="1"><stop offset="0" stopColor="#c9ccd1" /><stop offset="1" stopColor="#8b9098" /></linearGradient>
        <linearGradient id="plate" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ff9a33" /><stop offset="1" stopColor="#fb7a10" /></linearGradient>
      </defs>
      <path d="M-1600 420C-900 330-200 318 290 318s1100 20 1800 102z" fill="var(--hill)" />
      <rect x="146" y="60" width="18" height="336" fill="url(#post)" /><rect x="396" y="60" width="18" height="336" fill="url(#post)" />
      <rect x="28" y="26" width="512" height="250" rx="20" fill="#0002" />
      <rect x="20" y="16" width="512" height="250" rx="20" fill="url(#plate)" />
      <rect x="30" y="26" width="492" height="230" rx="13" fill="none" stroke="#1b1307" strokeWidth="5" />
      <g fill="#1b1307" fontWeight="600">
        <text x="56" y="76" fontSize="21">shop.example/products/2026/summer/</text>
        <text x="56" y="106" fontSize="21">garden-chairs?color=green&amp;size=l</text>
        <text x="150" y="212" fontSize="54" fontWeight="800">sho.rt/chairs</text>
      </g>
      <path d="M76 130v44a20 20 0 0 0 20 20h32m-18-18 18 18-18 18" fill="none" stroke="#1b1307" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
