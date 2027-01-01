import Link from 'next/link';
import { Ticket } from 'lucide-react';

export default function Logo() {
  return (
    <Link
      href="/"
      aria-label="EventFlow home"
      className="group font-heading hover:text-brand inline-flex shrink-0 items-center gap-2.5 text-2xl font-extrabold tracking-[-1px] transition-colors"
    >
      <Ticket className="fill-coral text-coral size-8 -rotate-12 stroke-[1.5] transition-transform duration-200 group-hover:-rotate-6" />
      <span>
        EventFlow<span className="text-coral">.</span>
      </span>
    </Link>
  );
}
