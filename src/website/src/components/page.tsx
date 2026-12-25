import type { ReactNode } from "react";
import { Footer } from "../sections/footer";
import { Nav } from "../sections/nav";

export function Page({
  title,
  lead,
  children,
}: {
  title: string;
  lead: string;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="mx-auto w-full max-w-[80rem] px-5 sm:px-8">
        <Nav />
      </div>
      <main className="mx-auto w-full max-w-[80rem] px-5 pt-10 pb-24 sm:px-8 md:pt-16 md:pb-36">
        <h1 className="max-w-4xl text-hero">{title}</h1>
        <p className="mt-5 max-w-[42rem] text-lead text-mute">{lead}</p>
        {children}
      </main>
      <Footer />
    </>
  );
}
