"""Render a Career Ops-generated RenderCV model using only the bundled themes."""

import json
import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path


def main(input_path: Path, output_path: Path) -> None:
    try:
        if version("rendercv") != "2.8":
            raise RuntimeError("this adapter requires RenderCV 2.8")
        from rendercv.renderer.pdf_png import generate_pdf
        from rendercv.renderer.typst import generate_typst
        from rendercv.schema.models.rendercv_model import RenderCVModel
    except (ImportError, PackageNotFoundError, RuntimeError):
        sys.exit('Install the optional renderer with: python -m pip install "rendercv[full]==2.8"')

    raw = json.loads(input_path.read_text(encoding="utf-8"))
    model = RenderCVModel.model_validate(raw)
    # The caller creates a private input directory containing only this model.
    # RenderCV uses it for theme lookup and as the Typst compilation root.
    model._input_file_path = input_path
    command = model.settings.render_command
    command.output_folder = input_path.parent
    command.typst_path = input_path.parent / "cv.typ"
    command.pdf_path = output_path
    command.dont_generate_markdown = True
    command.dont_generate_html = True
    command.dont_generate_png = True
    result = generate_typst(model)
    generate_pdf(model, result)


if __name__ == "__main__":
    try:
        main(Path(sys.argv[1]), Path(sys.argv[2]))
    except Exception as error:
        # Validation messages can embed personal CV data. Report field names
        # and types, or the renderer error class, without printing input values.
        if hasattr(error, "errors"):
            for issue in error.errors(include_input=False, include_context=False):
                print(f"RenderCV validation: {'.'.join(map(str, issue['loc']))}: {issue['type']}", file=sys.stderr)
        else:
            print(f"RenderCV failed: {type(error).__name__}", file=sys.stderr)
        sys.exit(1)
