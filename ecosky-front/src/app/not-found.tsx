import Link from "next/link";

export default function NotFound() {
  return <main id="main" className="lost"><h1>Nothing flies here</h1><p className="lede">There is no page at this address.</p><Link className="btn" href="/">Go to the start</Link></main>;
}
