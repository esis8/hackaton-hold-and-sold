# Hold & Sold

dApp de compraventa presencial de usados en Cardano. El vendedor firma una oferta compartible y el comprador reserva tADA. Antes del vencimiento, el comprador autoriza la venta en su wallet. Desde el vencimiento puede recuperar el principal de una reserva que sigue disponible. El vendedor verifica la confirmación antes de entregar.

La política de acuñación autentica las comisiones de nuevas reservas mediante ContractsLibrary Settings. Cada reserva fija su reparto y sus cierres prescinden del estado posterior de Settings. Los fondos y las firmas permanecen en las wallets de prueba.

## Protocolo y pruebas locales

Requisitos de línea base: Bash en Linux x64 o WSL2, Aiken 1.1.24, Node 22, JDK 21, `just` y Yaci DevKit 0.12.0. El código usa Aiken, MeshJS y ContractsLibrary (Aiken 0.1.0, SDK MeshJS 0.2.0). La base histórica fue generada por cardano-init 0.6.1 y el primer commit se conserva.

```bash
just build
```

```bash
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

La ejecución estricta arranca el devnet efímero local, comprueba el faucet y el indexador, corre los dos finales sobre UTxOs distintos y detiene Yaci. La suite prueba condiciones de Settings A → B y comprueba que la reserva anterior conserva sus términos. Las claves de prueba de la suite se generan en memoria.

La especificación de oferta, datum, redeemers, red, confirmaciones y recibo está en [spec/hold-and-sold.md](spec/hold-and-sold.md).

## Paquete de integración

El build genera `hold-and-sold-off-chain` con una entrada para navegador y una entrada de Node para diagnóstico y pruebas locales. La UI consume `hold-and-sold-off-chain` con la wallet CIP-30. `hold-and-sold-off-chain/fixture` incluye un fixture sintético v1 con dos ofertas firmadas, dos identidades y dos reservas. Para intercambiar la biblioteca localmente se puede ejecutar `npm pack` en `off-chain/` después del build.

El perfil Preprod recibe una clave externa mediante `.env.example`. El endpoint del navegador para lectura y evaluación es `/api/cardano/preprod`. La UI firma y envía por wallet. El arranque coordinado de la UI y las direcciones del despliegue se registrarán al integrar Preprod.
