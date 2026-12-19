import { type RefObject, useEffect, useState } from "react";

export type Page = "home" | "library" | "faq" | "privacy";

const paths: Record<Page, string> = { home: "/", library: "/library", faq: "/faq", privacy: "/faq#privacy" };

function currentPage(): Page {
  if (location.pathname === "/library") return "library";
  if (location.hash === "#privacy") return "privacy";
  return location.pathname === "/faq" || location.hash === "#faq" ? "faq" : "home";
}

// Client-side pages over real URLs; `focus` names the element to focus after the next render.
export function usePage(focus: RefObject<string>) {
  const [page, setPage] = useState(currentPage);

  useEffect(() => {
    const sync = () => {
      focus.current = "main";
      setPage(currentPage());
    };
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [focus]);

  function navigate(to: Page) {
    if (to === page) return;
    focus.current = "main";
    history.pushState(null, "", paths[to]);
    setPage(to);
  }

  return { page, navigate };
}
