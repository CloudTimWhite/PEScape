<div align="center">

<img src="docs/images/banner.png" alt="PEScape" width="760">

# 化境 PEScape

**An AI-assisted desktop workbench for computational chemistry**

[中文](README.md) · [Download latest](../../releases/latest) · [Issues](../../issues)


</div>


https://github.com/user-attachments/assets/25702861-1066-4108-bd73-f1dcce12fc8e
## What it is

PEScape is a Windows desktop app that puts the whole routine of a computational chemist in one window:

- **Build structures from one sentence** – molecules (name / SMILES), multi-component and metal-coordination systems, 372 bulk materials, Miller-index slabs, doping and adsorption; ask the AI to edit the generated structure.
- **Generate inputs** for Gaussian 16 (104 methods, 60 basis sets, 184 solvents), VASP (14 functionals with complete tag sets), xTB / CREST and Multiwfn.
- **Check inputs before they cost you queue time** – 46 Gaussian rules with one-click fixes; mandatory checks before saving, AI writes and submission.
- **Use your own cluster** over SSH – WinSCP-style site manager (imports WinSCP / PuTTY / OpenSSH configs, jump hosts), automatic cluster-environment detection, Slurm / LSF / PBS submission, a job panel, in-run patrol of running jobs, AI diagnosis of failures and one-click xTB / CREST installation.
- **Analyse results** – energies, convergence, frequencies, trajectory animation, orbital and density isosurfaces.
- **Optional AI assistant** (bring your own API key: DeepSeek, Qwen, Kimi, GLM, Ollama, vLLM or any OpenAI-compatible endpoint). Every change is shown as a red/green diff before it is written.

The UI is currently in Simplified Chinese.

## A note from the author

I am a complete beginner – not a programmer – who got tired of the repetitive parts of computational chemistry. Out of interest, I built this with the help of AI: **I defined the requirements, designed the features and tested it on real clusters; most of the code was written by Anthropic's Claude under my guidance** (see [AI_DEVELOPMENT.md](AI_DEVELOPMENT.md)). It surely has rough edges. **Everyone is welcome to use it, report problems and help maintain it.** Please always double-check generated inputs and results.

## Download

Get `PEScape-<version>-portable.exe` from [Releases](../../releases/latest) (Windows 10/11 x64, no installation). If SmartScreen warns, click *More info → Run anyway* (the binary is not code-signed yet).

## Privacy

PEScape has no server of its own and collects no usage data; calculation files move only between your PC and your own cluster. Public databases are contacted only when you use the matching feature (PubChem name lookup, COD crystal search, Basis Set Exchange download, one-click xTB/CREST install from GitHub), and only the name, formula or elements you entered are sent. When you use the AI assistant, your messages and the referenced files are sent to the model provider you chose. Passwords and keys are encrypted locally with Windows DPAPI. No Gaussian / VASP / Multiwfn binaries or POTCAR files are included.

## License

[GPL-3.0-or-later](LICENSE) since v0.0.3 (v0.0.2 and earlier: MIT). Copyright (C) 2026 CloudTimWhite. `src/core/ase-surface.js` is adapted from ASE and stays under LGPL-2.1-or-later. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Gaussian, VASP and other names are trademarks of their respective owners; this project is not affiliated with them or with Anthropic.
