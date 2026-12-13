#!/usr/bin/env python3
"""Explicit maintenance import; vendors PNG favicons and never runs in the app."""
import concurrent.futures
import hashlib
import json
import pathlib
import re
import struct
import unicodedata
import urllib.request
import zlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'docs/reference/financial-services-seed.md'
ICONS = ROOT / 'apps/web/public/assets/service-icons'
DATA = ROOT / 'apps/server/src/ledger/catalog/providers.json'
MANIFEST = ROOT / 'docs/reference/service-icons.json'


def png(data):
    if len(data) > 262144 or data[:8] != b'\x89PNG\r\n\x1a\n':
        return False
    offset, image = 8, False
    while offset + 12 <= len(data):
        length = struct.unpack('>I', data[offset:offset + 4])[0]
        kind = data[offset + 4:offset + 8]
        body = data[offset + 8:offset + 8 + length]
        if len(body) != length or offset + 12 + length > len(data):
            return False
        crc = struct.unpack('>I', data[offset + 8 + length:offset + 12 + length])[0]
        if zlib.crc32(kind + body) != crc:
            return False
        if offset == 8:
            if kind != b'IHDR' or length != 13:
                return False
            width, height = struct.unpack('>II', body[:8])
            if not (1 <= width <= 256 and 1 <= height <= 256):
                return False
        if kind == b'IDAT':
            image = True
        offset += length + 12
        if kind == b'IEND':
            return image and offset == len(data)
    return False


def download(pair):
    domain, url = pair
    try:
        with urllib.request.urlopen(url, timeout=12) as response:
            if response.status != 200:
                raise ValueError('unavailable icon')
            data = response.read(262145)
        if not png(data):
            raise ValueError('invalid icon')
        digest = hashlib.sha256(data).hexdigest()
        (ICONS / (digest + '.png')).write_bytes(data)
        return domain, {'source_url': url, 'sha256': digest, 'status': 'downloaded'}
    except Exception:
        return domain, {'source_url': url, 'sha256': None, 'status': 'unavailable'}


def slug(value):
    value = unicodedata.normalize('NFKD', value).encode('ascii', 'ignore').decode().lower()
    return re.sub('[^a-z0-9]+', '-', value).strip('-')[:52]


def main():
    rows = [
        [value.strip().strip('`') for value in line.strip().strip('|').split('|')]
        for line in SOURCE.read_text().splitlines()
        if line.startswith('| ') and line.split('|')[1].strip().isdigit()
    ]
    if len(rows) != 1000 or any(len(row) != 10 for row in rows):
        raise ValueError('expected 1000 complete provider rows')
    for row in rows:
        domain, website, url = row[5:8]
        if (not re.fullmatch('[a-z0-9.-]+', domain)
                or website != 'https://' + domain
                or url != 'https://www.google.com/s2/favicons?domain=' + domain + '&sz=128'):
            raise ValueError('invalid source URL')
    ICONS.mkdir(parents=True, exist_ok=True)
    urls = {row[5]: row[7] for row in rows}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        results = dict(pool.map(download, sorted(urls.items())))
    catalog, codes = [], set()
    for number, name, category, subtype, region, domain, website, url, aliases, priority in rows:
        code = slug(name) or 'service-' + number
        if code in codes:
            code = code[:48] + '-' + number
        if code in codes or not re.fullmatch('[a-z0-9][a-z0-9._-]{0,63}', code):
            raise ValueError('invalid provider code')
        codes.add(code)
        icon = results[domain]['sha256']
        kind = ('bank' if category == 'Banking' else 'exchange' if subtype == 'crypto_exchange'
                else 'fintech' if category == 'Payments' else 'other')
        catalog.append(dict(
            code=code, name=name, kind=kind, category=category, subtype=subtype,
            region=region, domain=domain, website=website,
            aliases=[value.strip() for value in aliases.split(';') if value.strip()],
            priority=priority, icon_url='/assets/service-icons/' + icon + '.png' if icon else None,
        ))
    DATA.parent.mkdir(parents=True, exist_ok=True)
    DATA.write_text(json.dumps(sorted(catalog, key=lambda row: row['code']), ensure_ascii=False, indent=2) + '\n')
    MANIFEST.write_text(json.dumps({
        'source_sha256': hashlib.sha256(SOURCE.read_bytes()).hexdigest(), 'icons': results,
    }, indent=2) + '\n')
    print(json.dumps({
        'entries': len(catalog), 'domains': len(results),
        'downloaded': sum(value['status'] == 'downloaded' for value in results.values()),
        'unavailable': sum(value['status'] == 'unavailable' for value in results.values()),
    }))


if __name__ == '__main__':
    main()
