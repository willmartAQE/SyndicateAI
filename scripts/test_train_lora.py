import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
SCRIPT_PATH = SCRIPTS_DIR / "train_lora.py"


class TrainLoraTests(unittest.TestCase):
    def test_01_normalize_multi_format_dataset_and_skip_invalid(self):
        sys.path.insert(0, str(SCRIPTS_DIR))
        import train_lora

        with tempfile.TemporaryDirectory() as tmp:
            ds_path = Path(tmp) / "data.jsonl"
            lines = [
                json.dumps({"messages": [{"role": "user", "content": "Scrivi fn Rust"}, {"role": "assistant", "content": "fn ok() {}"}]}),
                json.dumps({"instruction": "Spiega stop loss", "input": "trading", "output": "Limite massimo di perdita."}),
                json.dumps({"prompt": "Ciao", "completion": "Ciao! Come posso aiutarti?"}),
                "{not-valid-json",
                json.dumps({"prompt": "Empty", "completion": ""}),
            ]
            ds_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

            records = train_lora.load_and_normalize_dataset(str(ds_path))
            self.assertEqual(len(records), 3)
            self.assertEqual(records[0]["messages"][-1]["content"], "fn ok() {}")
            self.assertIn("trading", records[1]["messages"][0]["content"])
            self.assertEqual(records[2]["messages"][1]["content"], "Ciao! Come posso aiutarti?")

    def test_02_allowlist_and_qlora_mps_fallback(self):
        sys.path.insert(0, str(SCRIPTS_DIR))
        import train_lora

        self.assertTrue(train_lora.is_allowed_hf_model("Qwen/Qwen2.5-Coder-7B-Instruct"))
        self.assertTrue(train_lora.is_allowed_hf_model("meta-llama/Llama-3.2-3B-Instruct"))
        self.assertFalse(train_lora.is_allowed_hf_model("untrusted-org/remote-exec-model"))
        self.assertFalse(train_lora.is_allowed_hf_model("../local/escape"))

        resolved, notice = train_lora.resolve_training_method("qlora", has_cuda=False, has_mps=True)
        self.assertEqual(resolved, "lora")
        self.assertIsNotNone(notice)

        resolved_cuda, notice_cuda = train_lora.resolve_training_method("qlora", has_cuda=True, has_mps=False)
        self.assertEqual(resolved_cuda, "qlora")
        self.assertIsNone(notice_cuda)

    def test_03_probe_cli_outputs_valid_json(self):
        proc = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "--probe"],
            capture_output=True,
            text=True,
            check=True,
        )
        data = json.loads(proc.stdout.strip())
        self.assertIn("pythonFound", data)
        self.assertIn("readyForLora", data)
        self.assertIn("readyForQlora", data)
        self.assertTrue(data["pythonFound"])

    def test_04_dry_run_train_produces_progress_archive_and_never_leaks_secret(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ds_path = tmp_path / "train.jsonl"
            ds_path.write_text(
                json.dumps({"prompt": "Cos'è lo spread?", "completion": "La differenza tra denaro e lettera."}) + "\n",
                encoding="utf-8",
            )
            out_dir = tmp_path / "out"
            cfg_path = tmp_path / "cfg.json"
            secret_tok = "hf_super_secret_token_999"
            cfg_path.write_text(
                json.dumps(
                    {
                        "datasetPath": str(ds_path),
                        "outputDir": str(out_dir),
                        "baseModelHf": "Qwen/Qwen2.5-Coder-3B-Instruct",
                        "method": "qlora",
                        "epochs": 2,
                        "loraRank": 8,
                        "learningRate": 0.0002,
                        "hfToken": secret_tok,
                        "dryRun": True,
                    }
                ),
                encoding="utf-8",
            )
            proc = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), "--mode", "train", "--config", str(cfg_path)],
                capture_output=True,
                text=True,
                check=True,
            )
            combined = proc.stdout + proc.stderr
            self.assertNotIn(secret_tok, combined)
            events = [json.loads(line) for line in proc.stdout.splitlines() if line.strip().startswith("{")]
            self.assertTrue(any(e.get("type") == "progress" for e in events))
            self.assertTrue(any(e.get("type") == "complete" for e in events))
            archive = out_dir / "adapter.tar.gz"
            self.assertTrue(archive.is_file())
            with tarfile.open(archive, "r:gz") as tf:
                names = tf.getnames()
                self.assertIn("adapter/adapter_config.json", names)


if __name__ == "__main__":
    unittest.main()

