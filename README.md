# Hold & Sold

dApp de compraventa presencial de usados en Cardano. El vendedor firma una oferta compartible y el comprador reserva tADA. Antes del vencimiento, el comprador autoriza la venta en su wallet. Desde el vencimiento puede recuperar el principal de una reserva que sigue disponible. El vendedor verifica la confirmación antes de entregar.

La política de acuñación autentica las comisiones de nuevas reservas mediante ContractsLibrary Settings. Cada reserva fija su reparto y sus cierres prescinden del estado posterior de Settings. Los fondos y las firmas permanecen en las wallets de prueba.

## Protocolo y pruebas locales

Requisitos de línea base: Bash en Linux x64 o WSL2, Aiken 1.1.24, Node 22.12 o posterior, JDK 21, `just` y Yaci DevKit 0.12.0. El código usa Aiken, MeshJS y ContractsLibrary (Aiken 0.1.0, SDK MeshJS 0.2.0). La base histórica fue generada por cardano-init 0.6.1 y el primer commit se conserva.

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

## Arranque de Frontend en Preprod

Usá Node 22.12 o posterior con Aiken y `just`. Cargá la configuración pública del despliegue y la clave de un puerto Demeter compatible con Blockfrost de Preprod en el entorno del proceso. También podés copiar `.env.example` a `frontend/.env.local` y completar sus valores localmente.

```bash
just frontend
```

La receta compila el blueprint y el paquete off-chain, instala las dependencias fijadas y sirve la aplicación en [http://127.0.0.1:4173](http://127.0.0.1:4173). El proceso local autentica las consultas a Preprod desde `/api/cardano/preprod` con `DEMETER_API_KEY`. MeshJS evalúa habitualmente los scripts de forma local con Scalus y obtiene los parámetros de protocolo y modelos de costo mediante el proveedor. Seleccioná Preprod en la extensión CIP-30. Las wallets de prueba firman y envían. Para compartir enlaces entre dos equipos, ambos deben abrir el mismo checkout desde esa dirección de loopback.

La pantalla necesita la política, el token y la dirección de Settings de Preprod. Configuralos con `PREPROD_SETTINGS_POLICY_ID`, `PREPROD_SETTINGS_TOKEN_NAME` y `PREPROD_SETTINGS_ADDRESS`. Los valores públicos corresponden a la instancia del despliegue que se va a usar.

## Pruebas de Frontend

`just build` incluye el typecheck y la compilación de Frontend. Instalá Chromium para Playwright con `npx --prefix frontend playwright install chromium`, o configurá la ruta de un Chromium compatible mediante `PLAYWRIGHT_CHROMIUM_EXECUTABLE`. Luego ejecutá desde la raíz:

```bash
just test-frontend
```

La suite de Frontend usa un fixture y en sus casos de Preprod intercepta el indexador y simula la wallet. `CARDANO_INIT_REQUIRE_DEVNET=1 just test` ejecuta el E2E real del protocolo contra el Yaci local.
