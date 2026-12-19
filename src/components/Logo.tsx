export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="logo">
      <rect width="64" height="64" rx="15" fill="#c2562a" />
      <rect x="13" y="17" width="26" height="32" rx="4" fill="#f2c4ac" transform="rotate(-9 26 33)" />
      <rect x="22" y="13" width="29" height="37" rx="4.5" fill="#fffaf5" />
      <path
        d="M28.5 23.5h16M28.5 30.5h16M28.5 37.5h10"
        stroke="#c2562a"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
    </svg>
  )
}
