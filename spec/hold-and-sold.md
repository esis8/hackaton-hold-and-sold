# Protocolo Hold & Sold v1

Hold & Sold reserva tADA para una compraventa presencial. El vendedor firma una oferta portable. El comprador bloquea el principal y autoriza la venta si acepta el artículo. Desde el vencimiento el comprador puede recuperar el principal. El estado monetario proviene de transacciones confirmadas y del UTxO de reserva.

## Identidades y redes

| Identidad | Autoridad |
|---|---|
| Vendedor | Firma la oferta CIP-30/CIP-8 desde la dirección de pago que figura en el mensaje. Recibe el precio menos la comisión al liquidar. |
| Comprador | Firma el alta y ambos tipos de cierre. El seed del alta corresponde a su credencial de pago. |
| Plataforma | Recibe la comisión al liquidar en la dirección enterprise de la clave fijada en la reserva. |
| Administrador de Settings | Modifica los términos para altas futuras mediante `Propose` y `Apply` de ContractsLibrary. |

El protocolo usa testnet. En Yaci se valida el magic local `42`. En Preprod se usa magic `1` y el proveedor se verifica contra esa cadena. Una dirección testnet es compatible con más de una red. La aplicación contrasta la wallet y el proveedor antes de habilitar la firma. Las direcciones v1 de comprador y vendedor son base o enterprise con clave de pago.

## Oferta, comprobante e interfaz

La representación firmada es UTF-8 de un arreglo JSON compacto de trece cadenas, en este orden.

1. Dominio `hold-and-sold/offer` y versión `1`.
2. Red `yaci` o `preprod`, título NFC y dirección Bech32 del vendedor.
3. Principal en lovelace, nonce de 16 bytes, vencimiento de oferta en POSIX ms y duración de reserva en ms.
4. Policy ID de Settings, comisión en lovelace, hash de clave de pago de plataforma y SHA-256 de la miniatura.

Los enteros usan decimal canónico. Los bytes se representan en hex minúsculo en el payload. `offerId` es SHA-256 de los bytes firmados. La URL usa `#hs1=` y JSON compacto codificado en base64url sin relleno. El arreglo lleva MIME de la miniatura, miniatura, `COSE_Sign1` y `COSE_Key`. Los últimos tres campos son bytes en base64url sin relleno. El verificador exige coincidencia de payload, firma Ed25519, dirección protegida y clave de pago. Acepta JPEG o WebP hasta 2048 bytes. El límite de transporte es 6144 bytes y la UI verifica el enlace completo antes de compartirlo.

Un comprobante v1 contiene versión, red y `txHash#index`. Puede incluir el hash de cierre. `txHash` tiene 32 bytes en hex; el índice es decimal sin ceros iniciales. `verifySignedOffer` valida la oferta. `HoldAndSold.buildReserve`, `buildRelease` y `buildRefund` devuelven CBOR sin firmar, hash, referencia de reserva, datum y cargo de red. La wallet firma y envía. `queryConfirmation` distingue pendiente, confirmado por bloque o salida indexada y desconocido. `queryReservation` comprueba dirección, marcador y dato, y distingue reservada, recuperable, liquidada, devuelta, consumida con cierre desconocido y desconocida. Si se conoce la transacción de cierre, se comprueban el insumo consumido y sus pagos. Los fallos de red se pueden volver a consultar sin reenviar una firma. La oferta compartida no concede exclusividad sobre el artículo completo.

## Contrato y transacciones

El blueprint CIP-57 de `on-chain/validators/reservation.ak` se genera en `blueprint/plutus.json`. Los handlers `mint` y `spend` se parametrizan con policy ID y nombre del NFT de Settings. Comparten el hash aplicado, que es también la credencial de la dirección de la reserva.

| Elemento | Esquema Plutus |
|---|---|
| Settings `current` | Constructor 0 que envuelve un constructor 0 con comisión y hash de clave de plataforma. La instancia oficial se controla con el NFT de ContractsLibrary v0.1.0 y su SDK MeshJS 0.2.0. |
| Datum `Reservation` | Constructor 0 con `offerId`, referencia seed, dirección compradora, dirección vendedora, principal, comisión, hash de plataforma y vencimiento. Direcciones y referencias usan los tipos Cardano de Aiken. |
| Acuñación | `Mint(seedRef)` es constructor 0 y `Burn` constructor 1. El nombre del marcador se deriva por SHA-256 de la serialización Plutus de la referencia seed. |
| Gasto | `Release` es constructor 0 y `Refund` constructor 1. |
| Datum de pago | Constructor 0 con referencia de la reserva consumida y rol entero `0` vendedor, `1` plataforma, `2` comprador. |

### Alta

La política consume el seed de la credencial compradora, exige la firma del comprador, acuña una sola unidad y exige una única salida en la dirección de reserva. La salida guarda exclusivamente principal y marcador con datum inline. La política autentica el NFT de Settings configurado en el validador y exige que la comisión y su destinatario coincidan con `current`. Una propuesta pendiente deja vigente el valor anterior. El principal excede la comisión y la comisión es positiva. El builder comprueba slot, vigencia de oferta y min-ADA con el proveedor vigente.

### Cierre

El comprador firma un cierre que consume un solo UTxO del contrato y quema su marcador. El script comprueba las salidas etiquetadas con la referencia consumida, el destino y el importe exacto. En venta, el vendedor cobra principal menos comisión y la plataforma cobra la comisión. En recuperación, el comprador recibe el principal íntegro. El cargo de red se obtiene de fondos adicionales y se informa por separado en la respuesta del builder. El cierre verifica el datum original de esa reserva, aunque Settings haya cambiado o ya no esté disponible.

El vencimiento `T` se fija al construir el alta y se alinea con los slots del perfil. El validador exige un intervalo finito. `Release` requiere que todo el intervalo sea anterior a `T`. `Refund` requiere que su límite inferior sea mayor o igual a `T`. Los intervalos que cruzan `T` se rechazan en ambos caminos. El builder usa el reloj del indexador y la configuración de slots de la red.

## Montos de prueba

El fixture usa un precio de 30 tADA y comisiones de A y B de 2 y 3 tADA con destinatarios distintos. Los dos finales usan reservas distintas. La comisión está incluida en el precio acordado y se descuenta al vendedor. Los plazos abreviados de las pruebas permiten observar confirmaciones y vencimiento en Yaci. Los valores del fixture son datos de escenario.
