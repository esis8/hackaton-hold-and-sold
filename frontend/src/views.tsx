import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  encodeOfferFragment, imageHash, offerPayloadHex, ProtocolError,
  type FeeTerms, type OfferImage, type OfferTerms, type Receipt, type ReservationQuery, type SignedOffer,
} from "hold-and-sold-off-chain";
import { Alert, Facts, Row, Share, type WalletContext } from "./ui";
import { network, queryReceipt, simulated, verifyOffer } from "./runtime";
import { dateTime, readReceipt, receiptFragment, shareUrl, tada, toLovelace } from "./links";
import { chainTime, currentTerms, indexedFee, preprodPayer } from "./preprod";
import { fixture } from "./fixture";
import { imageSource, thumbnail } from "./photo";
import { humanError, statuses } from "./status";
import { canClose, signOffer, type ConnectedWallet } from "./wallet";

const errorLink = "No se pudo abrir la publicación. Copiá el enlace completo o pedile al vendedor que lo vuelva a compartir.";

function Heading({ title, subtitle }: { title: string; subtitle: string }) {
  return <div className="intro"><h1>{title}</h1><p>{subtitle}</p></div>;
}

function Photo({ image, title }: { image?: OfferImage; title: string }) {
  return <div className="photo">
    {image ? <img src={imageSource(image)} alt={title} /> : <div className="photo-empty"><span aria-hidden="true">+</span>La foto aparece acá</div>}
  </div>;
}

function Terms({ principal, commission, duration }: { principal: bigint; commission: bigint; duration?: number }) {
  return <Facts>
    <Row label="Precio">{tada(principal)}</Row>
    <Row label="Comisión descontada al vendedor">{tada(commission)}</Row>
    <Row label="Neto de venta" strong>{tada(principal - commission)}</Row>
    {duration && <Row label="Plazo desde la reserva">{duration / 60_000} min</Row>}
  </Facts>;
}

export function Publish({ context }: { context: WalletContext }) {
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [duration, setDuration] = useState(15);
  const [photo, setPhoto] = useState<OfferImage>();
  const [working, setWorking] = useState("");
  const [link, setLink] = useState("");
  const [terms, setTerms] = useState<FeeTerms>();
  const [error, setError] = useState("");
  const [termsError, setTermsError] = useState("");
  const fileVersion = useRef(0);
  const active = useRef(false);
  const estimatedPrice = (() => { try { return toLovelace(price); } catch { return 0n; } })();

  const refreshTerms = useCallback(async () => {
    if (simulated) return;
    try {
      setTermsError("");
      setTerms(await currentTerms());
    } catch (failure) {
      setTerms(undefined);
      setTermsError(humanError(failure, "No se pudo consultar la comisión vigente."));
    }
  }, []);
  useEffect(() => { void refreshTerms(); }, [refreshTerms]);

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    if (!context.wallet) { context.openWallet(); return; }
    const wallet = context.wallet;
    active.current = true;
    setError("");
    setLink("");
    setWorking("Consultando condiciones de Preprod…");
    try {
      const headline = title.trim().normalize("NFC");
      if (!headline || new TextEncoder().encode(headline).length > 120) {
        throw new ProtocolError("invalid_offer", "El título debe tener entre 1 y 120 bytes.");
      }
      if (!photo) throw new ProtocolError("invalid_offer", "Elegí una foto para la publicación.");
      const principalLovelace = toLovelace(price);
      await preprodPayer(wallet, context.selectedPreprod);
      const effectiveTerms = await currentTerms();
      setTerms(effectiveTerms);
      if (effectiveTerms.feeLovelace >= principalLovelace) {
        throw new ProtocolError("invalid_offer", "El precio debe superar la comisión de " + tada(effectiveTerms.feeLovelace) + ".");
      }
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const payload: OfferTerms = {
        ...effectiveTerms, network, title: headline, nonce, sellerAddress: wallet.address, principalLovelace,
        expiresAtMs: await chainTime() + 60 * 60_000, reserveDurationMs: duration * 60_000,
        settingsPolicyId: __PREPROD_SETTINGS__.policyId, imageSha256: imageHash(photo),
      };
      setWorking("Firma solicitada. Revisá los términos en tu wallet.");
      const bytes = offerPayloadHex(payload);
      const signature = await signOffer(wallet, bytes);
      const fragment = encodeOfferFragment(signature, photo);
      if (offerPayloadHex((await verifyOffer(fragment)).terms) !== bytes) {
        throw new ProtocolError("invalid_signature", "La wallet firmó términos distintos de los mostrados.");
      }
      setLink(shareUrl(fragment, "/oferta"));
    } catch (failure) {
      context.walletError(failure);
      setError(humanError(failure, "No se pudo publicar. Revisá la foto, la wallet y el proveedor antes de reintentar."));
    } finally {
      active.current = false;
      setWorking("");
    }
  }

  if (simulated) return <>
    <Heading title="Probá Hold & Sold" subtitle="Abrí una oferta firmada de ejemplo o verificá el comprobante de una operación simulada." />
    <div className="demo-grid">{fixture.reservations.map((item, index) =>
      <section className="panel" key={item.offerId}>
        <h2>{index === 0 ? "Venta presencial" : "Reintegro al vencimiento"}</h2>
        <p className="muted">Precio de la publicación · {tada(BigInt(item.principalLovelace))}</p>
        <div className="demo-links">
          <a className="button" href={shareUrl(item.fragment, "/oferta")}>Abrir oferta de ejemplo</a>
          <a className="text-link" href={shareUrl(receiptFragment(item.receipt), "/reserva")}>Abrir comprobante final</a>
        </div>
      </section>)}</div>
  </>;

  return <>
    <Heading title="Publicá un artículo" subtitle="Firmá las condiciones y compartí el enlace para que el comprador pueda reservar en Preprod." />
    <div className="columns">
      <form className="panel form" onSubmit={(event) => void publish(event)}>
        <h2>Datos de la publicación</h2>
        <fieldset disabled={Boolean(working)}>
          <label htmlFor="title">Título</label>
          <input id="title" required value={title} maxLength={120} onChange={(event) => { setTitle(event.target.value); setLink(""); }} placeholder="Ej. Cámara analógica" />
          <div className="two-fields">
            <div><label htmlFor="price">Precio en tADA</label>
              <input id="price" inputMode="decimal" required value={price} onChange={(event) => { setPrice(event.target.value); setLink(""); }} placeholder="30" /></div>
            <div><label htmlFor="duration">Plazo de reserva</label>
              <select id="duration" value={duration} onChange={(event) => { setDuration(Number(event.target.value)); setLink(""); }}>
                <option value={15}>15 minutos</option><option value={5}>5 minutos</option>
              </select></div>
          </div>
          <label htmlFor="photo">Foto del artículo</label>
          <input id="photo" type="file" accept="image/jpeg,image/webp,image/png" onChange={async (event) => {
            const version = ++fileVersion.current;
            const file = event.target.files?.[0];
            setLink("");
            setError("");
            setPhoto(undefined);
            if (!file) return;
            try {
              const result = await thumbnail(file);
              if (fileVersion.current === version) setPhoto(result);
            } catch (failure) {
              if (fileVersion.current === version) setError(humanError(failure, failure instanceof Error ? failure.message : "Elegí otra foto."));
            }
          }} />
          <small>La foto se comprime a una miniatura de hasta 2 KiB para incluirla en el enlace.</small>
        </fieldset>
        {context.wallet && <div className="address"><span>Dirección de cobro</span><code>{context.wallet.address}</code></div>}
        {termsError && <Alert danger>{termsError} <button type="button" className="text-link" onClick={() => void refreshTerms()}>Consultar comisión</button></Alert>}
        {error && <Alert danger>{error}</Alert>}
        {working && <Alert>{working}</Alert>}
        <button type="submit" disabled={Boolean(working)}>{context.wallet ? "Firmar y generar enlace" : "Conectar wallet para publicar"}</button>
        {link && <>
          <Share label="Enlace de la oferta firmada" value={link} />
          <a className="text-link" href={link}>Abrir publicación</a>
        </>}
      </form>
      <aside className="panel summary">
        <Photo image={photo} title={title || "Vista previa de la publicación"} />
        <div className="panel-body">
          <h2>{title.trim() || "Vista previa"}</h2>
          {terms && estimatedPrice > terms.feeLovelace
            ? <Terms principal={estimatedPrice} commission={terms.feeLovelace} duration={duration * 60_000} />
            : <Facts><Row label="Comisión al vender">{terms ? tada(terms.feeLovelace) : "Pendiente de consulta"}</Row></Facts>}
          <p className="muted">La oferta se puede aceptar durante una hora. El comprador revisa el costo de red al preparar la reserva.</p>
        </div>
      </aside>
    </div>
  </>;
}

export function OfferView({ reserve, disabled }: { reserve(offer: SignedOffer): void; disabled: boolean }) {
  const [offer, setOffer] = useState<SignedOffer>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void verifyOffer(location.hash).then((value) => { if (current) setOffer(value); }).catch((failure: unknown) => {
      if (current) setError(humanError(failure, errorLink));
    });
    return () => { current = false; };
  }, []);
  if (!offer) return <div className="intro"><h1>Oferta compartida</h1>{error ? <Alert danger>{error}</Alert> : <Alert>Verificando firma e imagen…</Alert>}</div>;
  const { terms } = offer;
  return <>
    <Heading title={terms.title} subtitle="Verificá el precio y la dirección de cobro antes de preparar la reserva." />
    <div className="columns detail">
      <section className="panel summary">
        <Photo image={offer.image} title={"Foto de " + terms.title} />
        <div className="panel-body"><span className="tag green">Firma de la oferta verificada</span>
          <div className="address"><span>Dirección de cobro firmada</span><code>{terms.sellerAddress}</code></div>
        </div>
      </section>
      <section className="panel form">
        <h2>Condiciones de la reserva</h2>
        <Terms principal={terms.principalLovelace} commission={terms.feeLovelace} duration={terms.reserveDurationMs} />
        <Facts>
          <Row label="Oferta válida hasta">{dateTime(terms.expiresAtMs)}</Row>
          <Row label="Costo de red">Se calcula al preparar</Row>
        </Facts>
        <p className="muted">Confirmá la disponibilidad con el vendedor. El enlace puede circular después de reservar el artículo.</p>
        <button type="button" disabled={disabled} onClick={() => reserve(offer)}>Preparar reserva</button>
      </section>
    </div>
  </>;
}

function ReceiptLookup({ initial, onSubmit }: { initial: string; onSubmit: (input: string) => void }) {
  const [value, setValue] = useState(initial);
  return <form className="panel lookup" onSubmit={(event) => { event.preventDefault(); onSubmit(value); }}>
    <label htmlFor="receipt">Enlace o referencia de reserva</label>
    <div className="inline-control">
      <input id="receipt" value={value} onChange={(event) => setValue(event.target.value)} required placeholder="txHash#index" />
      <button type="submit">Verificar</button>
    </div>
  </form>;
}

export function ReceiptView({ wallet, disabled, close }: {
  wallet?: ConnectedWallet; disabled: boolean;
  close(action: "release" | "refund", reservation: ReservationQuery): void;
}) {
  const [receipt, setReceipt] = useState<Receipt>();
  const [res, setRes] = useState<ReservationQuery>();
  const [fee, setFee] = useState<bigint>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef(0);

  const refresh = useCallback(async (target: Receipt) => {
    const version = ++request.current;
    setError("");
    setLoading(true);
    setFee(undefined);
    try {
      const result = await queryReceipt(target);
      if (request.current !== version) return;
      setRes(result);
      if (result.datum && !simulated) {
        const txFee = await indexedFee(result.closingTxHash ?? target.ref.split("#")[0]);
        if (request.current === version) setFee(txFee);
      }
    } catch (failure) {
      if (request.current !== version) return;
      setRes(undefined);
      setError(humanError(failure, "El proveedor no respondió. Actualizá la consulta cuando esté disponible."));
    } finally {
      if (request.current === version) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!location.hash) return;
    try {
      const target = readReceipt(location.hash, network);
      setReceipt(target);
      void refresh(target);
    } catch (failure) { setError(humanError(failure, "Pegá un comprobante válido.")); }
  }, [refresh]);

  function lookup(input: string) {
    try {
      const target = readReceipt(input, network);
      history.replaceState(null, "", shareUrl(receiptFragment(target), "/reserva"));
      setReceipt(target);
      setRes(undefined);
      void refresh(target);
    } catch (failure) {
      request.current += 1;
      setLoading(false);
      setReceipt(undefined);
      setRes(undefined);
      setError(humanError(failure, "Pegá un comprobante válido."));
    }
  }

  const status = res ? statuses[res.state] : undefined;
  const live = res?.state === "reserved" || res?.state === "refundable";
  const allowed = Boolean(live && res?.datum && (simulated || !wallet || canClose(wallet, res.datum)));
  const closed = res?.state === "refunded" || res?.state === "released";

  return <>
    <Heading title="Verificá una reserva" subtitle="Consultá el depósito y su cierre con el comprobante de cualquiera de las dos partes." />
    <ReceiptLookup initial={location.hash ? location.href : ""} onSubmit={lookup} />
    {error && <Alert danger>{error}</Alert>}
    {loading && <Alert>Consultando la reserva…</Alert>}
    {receipt && <div className="receipt-layout">
      <section className="panel form">
        <h2>Estado de la operación</h2>
        {status && <div><span className={"tag " + status.tone}>{status.label}</span><p>{status.description}</p></div>}
        {res?.datum && <Facts>
          <Row label="Principal">{tada(res.datum.principalLovelace)}</Row>
          <Row label="Comisión descontada al vender">{tada(res.datum.feeLovelace)}</Row>
          <Row label="Neto de venta">{tada(res.datum.principalLovelace - res.datum.feeLovelace)}</Row>
          {res.state === "refunded" && <Row label="Principal devuelto" strong>{tada(res.datum.principalLovelace)}</Row>}
          <Row label="Vencimiento">{dateTime(res.datum.deadlineMs)}</Row>
          <Row label={closed ? "Costo de red del cierre" : "Costo de red al reservar"}>
            {simulated ? tada(240000n) : fee !== undefined ? tada(fee) : "Pendiente de consulta"}
          </Row>
        </Facts>}
        <div className="buttons">
          <button type="button" className="secondary" disabled={loading} onClick={() => void refresh(receipt)}>Actualizar estado</button>
          {allowed && res && <button type="button" disabled={disabled || loading}
            onClick={() => close(res.state === "refundable" ? "refund" : "release", res)}>
            {res.state === "refundable" ? "Preparar reintegro" : "Preparar liberación"}
          </button>}
        </div>
        {live && !allowed && <small>Solo la wallet del comprador puede firmar el cierre.</small>}
      </section>
      <section className="panel form">
        <h2>Comprobante</h2>
        <div className="address"><span>Referencia de reserva</span><code>{receipt.ref}</code></div>
        {res?.datum && <div className="address"><span>Dirección del vendedor</span><code>{res.datum.seller}</code></div>}
        {closed && res?.closingTxHash && <div className="address"><span>Transacción de cierre confirmada</span><code>{res.closingTxHash}</code></div>}
        {res?.datum && <Share label="Enlace del comprobante verificado"
          value={shareUrl(receiptFragment({ ...receipt, closingTxHash: res.closingTxHash }), "/reserva")} />}
      </section>
    </div>}
  </>;
}
