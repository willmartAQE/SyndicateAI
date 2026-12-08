#!/usr/bin/env python3
"""
Syndicate AI canonical LoRA / QLoRA training & merge runner.
Used both locally by src-tauri/src/trainer.rs and remotely by server/worker-headless.mjs.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ALLOWED_HF_PREFIXES = (
    "Qwen/Qwen2.5",
    "Qwen/Qwen3",
    "meta-llama/Llama-3",
    "mistralai/",
    "google/gemma",
    "deepseek-ai/",
    "codellama/",
    "bigcode/",
)


def emit_event(payload: Dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def detect_nvidia_vram_gb() -> float:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            text=True,
            timeout=3,
            stderr=subprocess.DEVNULL,
        )
        total_mb = sum(
            float(line.strip())
            for line in out.splitlines()
            if line.strip() and re.match(r"^\d+(\.\d+)?$", line.strip())
        )
        return round(total_mb / 1024.0, 2)
    except Exception:
        return 0.0


def probe_environment() -> Dict[str, Any]:
    torch_ok = has_module("torch")
    cuda_ok = False
    mps_ok = False
    vram_gb = detect_nvidia_vram_gb()

    if torch_ok:
        try:
            import torch  # type: ignore

            cuda_ok = bool(torch.cuda.is_available())
            mps_backend = getattr(getattr(torch, "backends", None), "mps", None)
            mps_ok = bool(mps_backend and mps_backend.is_available())
            if cuda_ok and vram_gb <= 0.0:
                total_bytes = sum(
                    torch.cuda.get_device_properties(i).total_memory
                    for i in range(torch.cuda.device_count())
                )
                vram_gb = round(total_bytes / (1024.0**3), 2)
        except Exception:
            pass

    peft_ok = has_module("peft")
    transformers_ok = has_module("transformers")
    bnb_ok = has_module("bitsandbytes")
    trl_ok = has_module("trl")
    datasets_ok = has_module("datasets")

    core_ok = torch_ok and peft_ok and transformers_ok
    ready_lora = core_ok and (cuda_ok or mps_ok)
    ready_qlora = core_ok and cuda_ok and bnb_ok

    return {
        "pythonFound": True,
        "pythonVersion": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "torchAvailable": torch_ok,
        "cudaAvailable": cuda_ok,
        "mpsAvailable": mps_ok,
        "bitsandbytesAvailable": bnb_ok,
        "peftAvailable": peft_ok,
        "transformersAvailable": transformers_ok,
        "trlAvailable": trl_ok,
        "datasetsAvailable": datasets_ok,
        "gpuVramGb": vram_gb,
        "readyForLora": ready_lora,
        "readyForQlora": ready_qlora,
    }


def is_allowed_hf_model(repo_id: str, allow_any: bool = False) -> bool:
    clean = (repo_id or "").strip()
    if not clean or ".." in clean or clean.startswith("/") or clean.startswith("\\"):
        return False
    if not re.match(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$", clean):
        return False
    if allow_any:
        return True
    return any(clean.startswith(prefix) for prefix in ALLOWED_HF_PREFIXES)


def resolve_training_method(
    requested: str, has_cuda: bool, has_mps: bool
) -> Tuple[str, Optional[str]]:
    method = (requested or "qlora").strip().lower()
    if method not in ("lora", "qlora"):
        method = "qlora"
    if method == "qlora" and not has_cuda:
        if has_mps:
            return (
                "lora",
                "QLoRA (bitsandbytes 4-bit) non supporta Apple Silicon MPS: fallback automatico a LoRA fp16.",
            )
        return (
            "lora",
            "GPU CUDA assente: fallback a LoRA standard.",
        )
    return method, None


def load_and_normalize_dataset(dataset_path: str) -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []
    path = Path(dataset_path)
    if not path.is_file():
        raise FileNotFoundError(f"Dataset file not found: {dataset_path}")

    with path.open("r", encoding="utf-8") as fh:
        for raw_line in fh:
            line = raw_line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                continue
            if not isinstance(obj, dict):
                continue

            if isinstance(obj.get("messages"), list) and len(obj["messages"]) >= 2:
                msgs = [
                    {
                        "role": str(m.get("role", "user")).strip() or "user",
                        "content": str(m.get("content", "")).strip(),
                    }
                    for m in obj["messages"]
                    if isinstance(m, dict) and str(m.get("content", "")).strip()
                ]
                if len(msgs) >= 2:
                    records.append({"messages": msgs})
                continue

            if isinstance(obj.get("instruction"), str) and isinstance(obj.get("output"), str):
                inst = obj["instruction"].strip()
                inp = str(obj.get("input", "") or "").strip()
                out = obj["output"].strip()
                if inst and out:
                    user_text = f"{inst}\n\n{inp}" if inp else inst
                    records.append(
                        {
                            "messages": [
                                {"role": "user", "content": user_text},
                                {"role": "assistant", "content": out},
                            ]
                        }
                    )
                continue

            if isinstance(obj.get("prompt"), str) and isinstance(obj.get("completion"), str):
                p = obj["prompt"].strip()
                c = obj["completion"].strip()
                sys_p = str(obj.get("system", "") or "").strip()
                if p and c:
                    msgs = []
                    if sys_p:
                        msgs.append({"role": "system", "content": sys_p})
                    msgs.append({"role": "user", "content": p})
                    msgs.append({"role": "assistant", "content": c})
                    records.append({"messages": msgs})

    return records


def format_chat_text(messages: List[Dict[str, str]]) -> str:
    parts = []
    for m in messages:
        role = m.get("role", "user").lower()
        content = m.get("content", "")
        parts.append(f"<|im_start|>{role}\n{content}<|im_end|>")
    return "\n".join(parts)


def pack_adapter_tar_gz(adapter_dir: Path, archive_path: Path) -> int:
    with tarfile.open(archive_path, "w:gz") as tf:
        tf.add(adapter_dir, arcname="adapter")
    return archive_path.stat().st_size


def run_dry_run_training(cfg: Dict[str, Any], records: List[Dict[str, Any]]) -> None:
    out_dir = Path(cfg["outputDir"])
    adapter_dir = out_dir / "adapter"
    adapter_dir.mkdir(parents=True, exist_ok=True)
    epochs = max(1, int(cfg.get("epochs", 2)))
    total_steps = max(2, epochs * len(records))

    for step in range(1, total_steps + 1):
        epoch = min(epochs, 1 + ((step - 1) * epochs) // total_steps)
        loss = round(max(0.15, 1.8 - (step / total_steps) * 1.1), 4)
        emit_event(
            {
                "type": "progress",
                "phase": "training",
                "epoch": epoch,
                "totalEpochs": epochs,
                "step": step,
                "totalSteps": total_steps,
                "loss": loss,
                "etaSec": max(0, total_steps - step),
            }
        )
        time.sleep(0.01)

    (adapter_dir / "adapter_config.json").write_text(
        json.dumps(
            {
                "peft_type": "LORA",
                "base_model_name_or_path": cfg["baseModelHf"],
                "r": int(cfg.get("loraRank", 16)),
                "lora_alpha": int(cfg.get("loraAlpha", 32)),
                "task_type": "CAUSAL_LM",
                "dry_run": True,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    (adapter_dir / "adapter_model.safetensors").write_bytes(b"SYND_DRY_RUN_ADAPTER")

    archive_path = out_dir / "adapter.tar.gz"
    archive_bytes = pack_adapter_tar_gz(adapter_dir, archive_path)
    emit_event(
        {
            "type": "complete",
            "adapterDir": str(adapter_dir),
            "archivePath": str(archive_path),
            "archiveBytes": archive_bytes,
            "mergedDir": None,
            "samplesCount": len(records),
            "finalLoss": 0.7,
        }
    )


def run_real_training(cfg: Dict[str, Any]) -> None:
    allow_any = bool(cfg.get("allowAnyModel", False))
    base_model_hf = str(cfg.get("baseModelHf", "")).strip()
    if not is_allowed_hf_model(base_model_hf, allow_any=allow_any):
        raise ValueError(f"Modello HuggingFace non consentito o non valido: {base_model_hf}")

    records = load_and_normalize_dataset(str(cfg["datasetPath"]))
    if len(records) == 0:
        raise ValueError("Il dataset JSONL non contiene esempi di addestramento validi.")

    if bool(cfg.get("dryRun", False)):
        run_dry_run_training(cfg, records)
        return

    env_info = probe_environment()
    if not (env_info["torchAvailable"] and env_info["peftAvailable"] and env_info["transformersAvailable"]):
        raise RuntimeError(
            "Dipendenze PyTorch/PEFT/Transformers mancanti nell'ambiente Python. Esegui il setup del trainer."
        )

    method, notice = resolve_training_method(
        str(cfg.get("method", "qlora")),
        has_cuda=bool(env_info["cudaAvailable"]),
        has_mps=bool(env_info["mpsAvailable"]),
    )
    if notice:
        emit_event({"type": "log", "level": "warn", "message": notice})

    if not env_info["cudaAvailable"] and not env_info["mpsAvailable"] and not bool(cfg.get("allowCpu", False)):
        raise RuntimeError("Nessuna GPU CUDA o Apple Silicon MPS rilevata per il fine-tuning locale.")

    import torch  # type: ignore
    from datasets import Dataset  # type: ignore
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training  # type: ignore
    from transformers import (  # type: ignore
        AutoModelForCausalLM,
        AutoTokenizer,
        DataCollatorForLanguageModeling,
        Trainer,
        TrainerCallback,
        TrainingArguments,
    )

    hf_token = str(cfg.get("hfToken") or "").strip() or None
    out_dir = Path(cfg["outputDir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    adapter_dir = out_dir / "adapter"

    emit_event({"type": "log", "level": "info", "message": f"Caricamento modello base {base_model_hf} ({method.upper()})..."})

    tokenizer = AutoTokenizer.from_pretrained(
        base_model_hf,
        token=hf_token,
        trust_remote_code=False,
    )
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    model_kwargs: Dict[str, Any] = {
        "token": hf_token,
        "trust_remote_code": False,
    }
    if method == "qlora" and env_info["cudaAvailable"] and env_info["bitsandbytesAvailable"]:
        from transformers import BitsAndBytesConfig  # type: ignore

        compute_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        model_kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=compute_dtype,
        )
        model_kwargs["device_map"] = "auto"
    elif env_info["cudaAvailable"]:
        model_kwargs["torch_dtype"] = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        model_kwargs["device_map"] = "auto"
    elif env_info["mpsAvailable"]:
        model_kwargs["torch_dtype"] = torch.float16
    else:
        model_kwargs["torch_dtype"] = torch.float32

    model = AutoModelForCausalLM.from_pretrained(base_model_hf, **model_kwargs)
    if method == "qlora":
        model = prepare_model_for_kbit_training(model)

    lora_rank = int(cfg.get("loraRank", 16))
    lora_alpha = int(cfg.get("loraAlpha", lora_rank * 2))
    lora_cfg = LoraConfig(
        r=lora_rank,
        lora_alpha=lora_alpha,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora_cfg)

    max_seq_len = int(cfg.get("maxSeqLen", 1024))
    texts = [{"text": format_chat_text(r["messages"])} for r in records]
    raw_ds = Dataset.from_list(texts)

    def tokenize_fn(batch: Dict[str, List[str]]) -> Dict[str, Any]:
        return tokenizer(
            batch["text"],
            truncation=True,
            max_length=max_seq_len,
            padding=False,
        )

    tok_ds = raw_ds.map(tokenize_fn, batched=True, remove_columns=["text"])

    epochs = max(1, min(20, int(cfg.get("epochs", 3))))
    lr = float(cfg.get("learningRate", 2e-4))
    batch_size = max(1, int(cfg.get("batchSize", 1)))
    grad_accum = max(1, int(cfg.get("gradAccum", 4)))
    started_at = time.time()
    last_loss = 0.0

    class SyndProgressCallback(TrainerCallback):
        def on_log(self, args: Any, state: Any, control: Any, logs: Optional[Dict[str, Any]] = None, **kwargs: Any) -> None:
            nonlocal last_loss
            loss_val = float((logs or {}).get("loss", last_loss))
            last_loss = loss_val
            max_steps = max(1, int(state.max_steps or 1))
            cur_step = int(state.global_step or 0)
            elapsed = max(0.1, time.time() - started_at)
            eta = int((elapsed / max(1, cur_step)) * max(0, max_steps - cur_step)) if cur_step > 0 else 0
            emit_event(
                {
                    "type": "progress",
                    "phase": "training",
                    "epoch": round(float(state.epoch or 1.0), 2),
                    "totalEpochs": epochs,
                    "step": cur_step,
                    "totalSteps": max_steps,
                    "loss": round(loss_val, 4),
                    "etaSec": eta,
                }
            )

    training_args = TrainingArguments(
        output_dir=str(out_dir / "checkpoints"),
        num_train_epochs=epochs,
        per_device_train_batch_size=batch_size,
        gradient_accumulation_steps=grad_accum,
        learning_rate=lr,
        logging_steps=1,
        save_strategy="no",
        fp16=bool(env_info["cudaAvailable"] and not torch.cuda.is_bf16_supported()),
        bf16=bool(env_info["cudaAvailable"] and torch.cuda.is_bf16_supported()),
        use_mps_device=bool(env_info["mpsAvailable"] and not env_info["cudaAvailable"]),
        report_to=[],
        remove_unused_columns=False,
    )

    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=tok_ds,
        data_collator=DataCollatorForLanguageModeling(tokenizer=tokenizer, mlm=False),
        callbacks=[SyndProgressCallback()],
    )
    trainer.train()

    adapter_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))

    archive_path = out_dir / "adapter.tar.gz"
    archive_bytes = pack_adapter_tar_gz(adapter_dir, archive_path)

    merged_dir: Optional[Path] = None
    if bool(cfg.get("mergeWeights", False)):
        emit_event({"type": "log", "level": "info", "message": "Unione pesi LoRA con modello base in corso..."})
        merged_dir = out_dir / "merged_hf"
        merge_adapter_weights(
            base_model_hf=base_model_hf,
            adapter_dir=adapter_dir,
            output_dir=merged_dir,
            hf_token=hf_token,
            allow_any=allow_any,
        )

    emit_event(
        {
            "type": "complete",
            "adapterDir": str(adapter_dir),
            "archivePath": str(archive_path),
            "archiveBytes": archive_bytes,
            "mergedDir": str(merged_dir) if merged_dir else None,
            "samplesCount": len(records),
            "finalLoss": round(last_loss, 4),
        }
    )


def merge_adapter_weights(
    base_model_hf: str,
    adapter_dir: Path,
    output_dir: Path,
    hf_token: Optional[str] = None,
    allow_any: bool = False,
) -> Path:
    if not is_allowed_hf_model(base_model_hf, allow_any=allow_any):
        raise ValueError(f"Modello HuggingFace non consentito: {base_model_hf}")
    import torch  # type: ignore
    from peft import PeftModel  # type: ignore
    from transformers import AutoModelForCausalLM, AutoTokenizer  # type: ignore

    output_dir.mkdir(parents=True, exist_ok=True)
    dtype = torch.float16 if torch.cuda.is_available() else torch.float32
    base = AutoModelForCausalLM.from_pretrained(
        base_model_hf,
        torch_dtype=dtype,
        token=hf_token,
        trust_remote_code=False,
    )
    tokenizer = AutoTokenizer.from_pretrained(base_model_hf, token=hf_token, trust_remote_code=False)
    peft_model = PeftModel.from_pretrained(base, str(adapter_dir))
    merged = peft_model.merge_and_unload()
    merged.save_pretrained(str(output_dir), safe_serialization=True)
    tokenizer.save_pretrained(str(output_dir))
    return output_dir


def main() -> None:
    parser = argparse.ArgumentParser(description="Syndicate AI LoRA/QLoRA Trainer")
    parser.add_argument("--probe", action="store_true", help="Probe Python/GPU training environment")
    parser.add_argument("--mode", choices=["train", "merge"], default="train")
    parser.add_argument("--config", type=str, help="Path to JSON training/merge config")
    parser.add_argument("--dry-run", action="store_true", help="Run deterministic dry-run training without PyTorch")
    args = parser.parse_args()

    if args.probe:
        print(json.dumps(probe_environment()), flush=True)
        return

    if not args.config:
        parser.error("--config is required unless --probe is specified")

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    if args.dry_run:
        cfg["dryRun"] = True
    try:
        if args.mode == "merge":
            out = merge_adapter_weights(
                base_model_hf=str(cfg["baseModelHf"]),
                adapter_dir=Path(cfg["adapterDir"]),
                output_dir=Path(cfg["outputDir"]),
                hf_token=str(cfg.get("hfToken") or "").strip() or None,
                allow_any=bool(cfg.get("allowAnyModel", False)),
            )
            emit_event({"type": "complete", "mergedDir": str(out)})
        else:
            run_real_training(cfg)
    except Exception as exc:
        # Never print config contents (which may include hfToken)
        emit_event({"type": "error", "error": str(exc)})
        sys.exit(1)


if __name__ == "__main__":
    main()

