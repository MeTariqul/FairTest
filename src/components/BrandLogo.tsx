export function FairTestMark({size = 24}: {size?: number}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="28" height="28" rx="6" fill="#0F172A" />
      <path
        d="M8.25 7.5H19.75V10.5H11.5V13.1H17.5V15.85H11.5V20.5H8.25V7.5Z"
        fill="#FFFFFF"
      />
      <path
        d="M15.25 18.6L17.25 20.6L21.1 16.35"
        stroke="#60A5FA"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function BrandLogo({size = 'md'}: {size?: 'sm' | 'md'}) {
  const markSize = size === 'sm' ? 22 : 26;
  const textClass = size === 'sm' ? 'text-base' : 'text-lg';
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <FairTestMark size={markSize} />
      <span className={`font-display ${textClass} font-bold tracking-tight text-slate-900`}>
        FairTest
      </span>
    </span>
  );
}
