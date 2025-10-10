import Image from "next/image";
import { Target, CalendarClock, Gem, Sparkles } from "lucide-react";
import Icon from "./icon.png";

export default function Page() {
  return (
    <main className="min-h-screen flex flex-col bg-gradient-to-br from-pink-100 via-rose-50 to-indigo-100 text-slate-900">
      <div className="flex-1 mx-auto max-w-5xl px-6 py-20 pb-32">
        {/* Header: left-aligned image + title */}
        <header className="mb-12 flex items-center gap-5 sm:gap-6">
          <div className="flex-shrink-0 h-14 w-14 sm:h-16 sm:w-16 md:h-20 md:w-20">
            <Image
              src={Icon}
              alt="Grindstone logo"
              width={80}
              height={80}
              className="object-contain w-full h-full"
              priority
            />
          </div>
          <div>
            <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight">
              Grindstone
            </h1>
            <p className="mt-2 text-slate-700 text-base sm:text-lg">
              A gamified, goal-driven productivity app that helps you stay
              consistently motivated.
            </p>
          </div>
        </header>

        {/* Features */}
        <section className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <Feature
            icon={<Target size={20} />}
            title="Set clear goals"
            desc="Turn ideas into simple, trackable steps."
          />
          <Feature
            icon={<CalendarClock size={20} />}
            title="Plan effortlessly"
            desc="See progress in a clean, calendar-based view."
          />
          <Feature
            icon={<Gem size={20} />}
            title="Stay motivated"
            desc="Earn Stones for milestones and focus sessions."
          />
          <Feature
            icon={<Sparkles size={20} />}
            title="Keep it fun"
            desc="Compete with your friends to defeat monsters."
          />
        </section>
      </div>

      {/* Footer */}
      <footer className="fixed bottom-0 left-0 w-full bg-gradient-to-b from-white/0 via-white/40 to-white/80 backdrop-blur-sm py-4 text-center text-sm text-slate-600">
        <div className="mx-auto max-w-5xl px-6">
          © {new Date().getFullYear()} Grindstone
        </div>
      </footer>
    </main>
  );
}

function Feature({
  icon,
  title,
  desc,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <div className="rounded-2xl bg-white/70 p-6 shadow-sm ring-1 ring-black/5">
      <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700">
        {icon}
      </div>
      <h3 className="text-base font-semibold mb-1">{title}</h3>
      <p className="text-sm text-slate-700 leading-relaxed">{desc}</p>
    </div>
  );
}
