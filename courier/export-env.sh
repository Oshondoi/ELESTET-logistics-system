#!/bin/bash
sudo awk -F= '/^COURIER_SECRET=/{print "TEKSHER_COURIER_SECRET="$2}' /etc/elestet-courier.env
echo TEKSHER_COURIER_URL=https://195.38.164.247.sslip.io
