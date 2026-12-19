# Export a CV with RenderCV

## Install the optional renderer

Create a Python 3.12+ virtual environment and install the tested RenderCV version.

```bash
python3 -m venv .venv-rendercv
.venv-rendercv/bin/python -m pip install "rendercv[full]==2.8"
export CAREER_OPS_RENDERCV_PYTHON="$PWD/.venv-rendercv/bin/python"
```

On Windows, use the interpreter under `.venv-rendercv\Scripts\python.exe`. The export uses `python3` when the interpreter override is unset.

## Export

Ask your AI CLI to run Career Ops PDF mode with `--rendercv=engineeringresumes`. To export directly from the JSON payload accepted by `build-cv-html.mjs`, run:

```bash
npm run pdf:rendercv -- /tmp/tailored-cv.json output/cv-rendercv.pdf --theme=engineeringresumes
```

The direct export uses the bundled Typst engine and themes in the RenderCV installation. Available themes are `classic`, `ember`, `engineeringclassic`, `engineeringresumes`, `harvard`, `ink`, `moderncv`, `opal` and `sb2nov`. Set `--format=a4` or `--format=letter` to override the configured paper size. The renderer defaults to English and recognizes Vietnamese CV payloads. Use `--locale` with a RenderCV language name for another locale.

The alternate PDF is a standalone export for manual use. Dashboard regeneration, batch rendering, and tracked CVs use the existing HTML workflow. RenderCV controls typography and layout. This export accepts text-based CVs. If the payload includes a photo, it reports an error. A render over the configured CV page budget keeps any previous PDF at the destination.

To test the optional renderer end to end, run `node --test tests/rendercv-export.test.mjs` with `CAREER_OPS_RENDERCV_PYTHON` set.
