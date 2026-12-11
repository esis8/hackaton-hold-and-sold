import type { ReservationStatus } from "hold-and-sold-off-chain";
import { WalletChanged } from "./wallet";

export const statuses: Record<ReservationStatus, { label: string; description: string; tone: string }> = {
  reserved: { label: "Reserva confirmada", description: "El principal está bloqueado. El comprador puede liberar el pago tras revisar el artículo.", tone: "amber" },
  refundable: { label: "Reserva vencida", description: "El comprador puede recuperar el principal íntegro. La transacción de reintegro tiene un costo de red aparte.", tone: "amber" },
  released: { label: "Pago confirmado", description: "La cadena acredita el pago al vendedor y a la plataforma. El vendedor ya puede entregar el artículo.", tone: "green" },
  refunded: { label: "Reintegro confirmado", description: "La cadena acredita la devolución del principal al comprador.", tone: "green" },
  spent_unknown: { label: "Salida consumida", description: "Falta verificar el pago o el reintegro. Actualizá la consulta o abrí el comprobante final con su hash de cierre.", tone: "amber" },
  unknown: { label: "Estado desconocido", description: "La reserva todavía puede estar indexándose o el proveedor puede estar inaccesible. Revisá la referencia y actualizá la consulta.", tone: "amber" },
};

export function humanError(error: unknown, fallback: string): string {
  const code = (error as { code?: string } | null)?.code;
  if (error instanceof Error) {
    if (code === "offer_expired") return error.message + " Pedile al vendedor una oferta nueva.";
    if (code === "terms_changed") return error.message + " Si la publicación quedó desactualizada, pedile al vendedor un enlace nuevo.";
    if (code === "invalid_signature" || code === "invalid_offer") return error.message + " Revisá el enlace o pedí uno nuevo.";
    if (code === "already_spent" || code === "invalid_validity") return error.message + " Actualizá el comprobante.";
    if (code === "insufficient_collateral") return "Colateral insuficiente. Prepará un UTxO de solo tADA y volvé a intentar.";
    if (code === "insufficient_funds") return error.message + " Revisá el saldo de prueba y el costo de red.";
    if (code && /^[a-z_]+$/.test(code)) return error.message;
    if (error instanceof WalletChanged) return error.message;
  }
  return fallback;
}
