import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Maximize2, X } from "lucide-react";
import type { OfferImage } from "hold-and-sold-off-chain";
import { loadListingPhoto, loadProfilePhoto, type PublicProfileInput } from "./marketplaceClient";
import { imageSource } from "./photo";

type Identity = Pick<PublicProfileInput, "photo" | "photoRef"> & { sellerAddress?: string };
function createCache() {
  const requests = new Map<string, Promise<string | undefined>>();
  const controller = new AbortController();
  return {
    dispose() { controller.abort(); requests.clear(); },
    get(id: string, sellerAddress: string, photoRef: string) {
      if (requests.has(id)) return requests.get(id)!;
      if (requests.size >= 64) requests.delete(requests.keys().next().value!);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
      const request = loadProfilePhoto({ sellerAddress, photoRef }, signal)
        .then(photo => photo && imageSource(photo)).catch(() => undefined);
      requests.set(id, request);
      return request;
    },
  };
}

const AvatarCache = createContext<ReturnType<typeof createCache> | null>(null);

// Retain only public avatars in memory for the active account and document.
export function PhotoScope({ account, children }: { account?: string; children: React.ReactNode }) {
  const cache = useMemo(createCache, [account]);
  useEffect(() => () => cache.dispose(), [cache]);
  return <AvatarCache.Provider value={cache}>{children}</AvatarCache.Provider>;
}

function whenVisible(start: () => void) {
  const check = () => {
    if (document.hidden) return;
    document.removeEventListener("visibilitychange", check);
    start();
  };
  document.addEventListener("visibilitychange", check);
  check();
  return () => document.removeEventListener("visibilitychange", check);
}

export function AvatarImage({ profile, fallback }: { profile: Identity; fallback: React.ReactNode }) {
  const { photoRef, sellerAddress, photo } = profile;
  const cache = useContext(AvatarCache);
  const element = useRef<HTMLSpanElement>(null);
  const [image, setImage] = useState<{ id: string; src: string; cache: typeof cache }>();
  const [failed, setFailed] = useState("");
  const id = sellerAddress + "/" + photoRef;
  useEffect(() => {
    if (!cache || !element.current || photo || !sellerAddress || !photoRef) return;
    let active = true;
    let stop: (() => void) | undefined;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      stop = whenVisible(() => {
        void cache.get(id, sellerAddress, photoRef).then(src => {
          if (active && src) setImage({ id, src, cache });
        });
      });
    }, { rootMargin: "160px" });
    observer.observe(element.current);
    return () => { active = false; stop?.(); observer.disconnect(); };
  }, [cache, id, photo, photoRef, sellerAddress]);
  const local = useMemo(() => photo && imageSource(photo), [photo]);
  const src = local ?? (image?.id === id && image.cache === cache ? image.src : undefined);
  return <span ref={element}>{src && src !== failed
    ? <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} /> : fallback}</span>;
}

export function Photo({ image, title, fragment, deferDetail }: {
  image?: OfferImage; title: string; fragment?: string; deferDetail?: boolean;
}) {
  const [enlarged, setEnlarged] = useState<string>();
  const detail = deferDetail && enlarged !== fragment ? undefined : fragment;
  const [large, setLarge] = useState<{ fragment: string; image: OfferImage }>();
  const viewer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!detail) return;
    const request = new AbortController();
    const stop = whenVisible(() => {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
      void loadListingPhoto(detail, signal).then(value => {
        if (value && !signal.aborted) setLarge({ fragment: detail, image: value });
      }).catch(() => {
        // The signed thumbnail works independently of photo storage.
      });
    });
    return () => { stop(); request.abort(); };
  }, [detail]);
  const expanded = large && large.fragment === detail ? large.image : undefined;
  const src = useMemo(() => image && imageSource(expanded ?? image), [expanded, image]);
  if (!src) return <div className="photo photo-empty"><Camera />Your photo will appear here</div>;
  return <div className="photo">
    <img src={src} alt={title} onError={() => { if (expanded) setLarge(undefined); }} />
    <button type="button" className="zoom" aria-label="Enlarge photo" aria-haspopup="dialog" onClick={() => {
      setEnlarged(fragment);
      viewer.current?.showModal();
    }}>
      <Maximize2 />
    </button>
    <dialog className="lightbox" ref={viewer} aria-label="Item photo preview">
      <button type="button" aria-label="Close photo" className="quiet" onClick={()=>viewer.current?.close()}><X /></button>
      <img src={src} alt={title}/>
    </dialog>
  </div>;
}
