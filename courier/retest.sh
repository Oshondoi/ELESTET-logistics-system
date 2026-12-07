#!/bin/bash
secret=$(sudo awk -F= '/^COURIER_SECRET=/{print $2}' /etc/elestet-courier.env)
curl -sS -o /dev/null -w "FORWARD:%{http_code}\n" -X POST https://195.38.164.247.sslip.io/forward \
  -H "x-courier-secret: ${secret}" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://label.teksher.kg","method":"GET","headers":{},"body":null}'
