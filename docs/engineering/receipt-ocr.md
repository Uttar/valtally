# Receipt OCR preparation

The Ingestion `ReceiptOcrProvider` boundary accepts a private image and cancellation
signal and returns an untrusted receipt draft. Different API adapters implement
this boundary; Ledger and the item editor do not depend on a provider response.
No provider is registered in the running server, no public upload route exists,
and no image, endpoint, credential or retention capability is enabled by the current application.

`createPaddleOcrProvider` prepares a single PNG/JPEG for PaddleOCR 3.x General OCR:
`POST /ocr`, an inline base64 `file`, `fileType: 1`, and `visualize: false`.
It normalizes `errorCode: 0` and `result.ocrResults[0].prunedResult` text, scores
and optional polygons. It rejects mismatched arrays and excessive/invalid data,
and returns bounded typed errors without provider diagnostic prose.

General OCR is text/layout recognition, not a receipt parser. The prepared adapter
leaves receipt fields and item semantics unresolved. A later structure-extraction
step must map text to an editable draft, preserve unknown fields and verify exact
amounts using the existing Ledger itemization contract. Confidence is advisory;
matching totals alone do not establish correctness. Text is data, never executable
instructions, HTML or authority to select endpoints or commit transactions.

Before connecting a real service: select the model/languages and a pinned runtime;
configure an operator-owned endpoint and private transport; bound image dimensions
and response bytes (1 MiB), set a finite timeout, honor cancellation, disallow
redirects and user-controlled URLs, and keep bodies/credentials out of logs.
Use the existing access/space checks and explicit user-authorized data handling
when adding an upload route. Provider switching must not transmit a receipt to a
second destination implicitly. Image storage/retention requires its own explicit
product decision. Test development with synthetic documents only.

Provider contract reference: [PaddleOCR General OCR HTTP service contract](https://github.com/PaddlePaddle/PaddleOCR/blob/main/docs/version3.x/pipeline_usage/OCR.en.md).
