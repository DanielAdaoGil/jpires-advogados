# PayPay (Angola) — serviço de apoio para o site JPires

Esta pasta contém um **servidor pequeno** (Node.js) que cria pedidos PayPay
de forma segura. Ele existe porque a API PayPay exige **chave privada RSA** e
assinatura — isso **nunca** pode ficar no browser nem no site estático.

## O que faz
- `POST /api/paypay/create` — cria um pedido `instant_trade` (PayPay App / QR)
  ou `MULTICAIXA Reference` e devolve `dynamic_link` / `reference_id`.
- `POST /api/paypay/notify` — recebe a notificação assíncrona do PayPay e
  confirma com `success` (valida a assinatura com a chave pública PayPay).
- `GET /api/paypay/query?out_trade_no=...` — consulta o estado de um pedido.

## Antes de usar (dados reais necessários)
1. Conta empresarial PayPay verificada.
2. Contrato comercial assinado com a PayPay.
3. Valores fornecidos pela PayPay: `partner_id` e `sale_product_code`.
4. Par de chaves RSA 1024 bits (a chave pública é enviada ao portal PayPay;
   a chave privada fica só neste servidor).
5. URL pública HTTPS para notificações (`PAYPAY_NOTIFY_URL`).

## Configuração
1. Copiar `.env.example` para `.env` e preencher.
2. Instalar dependências: `npm install`
3. Arrancar: `npm start`

## Nota importante
- O site (Astro) é estático: este servidor tem de correr num alojamento com
  Node.js/HTTPS (ex.: VPS, serviço cloud). O frontend chama este servidor pelo
  endereço configurado em `data-paypay-endpoint` no formulário.
- Não há confirmação automática de pagamento no site sem este servidor activo e
  sem a URL de notificação configurada no portal PayPay.
- Valores e credenciais marcados com `⚠️ CONFIRMAR` devem ser confirmados antes
  de usar em produção.
