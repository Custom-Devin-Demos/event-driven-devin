PY ?= python3

.PHONY: install demo mia texas test data clean

install:
	$(PY) -m pip install -r requirements.txt

demo:            ## run every rollout and write reports to out/
	$(PY) -m dfa_migration run rollouts/*.yaml

mia:
	$(PY) -m dfa_migration run rollouts/mia-airport.yaml

texas:
	$(PY) -m dfa_migration run rollouts/texas-border.yaml

test:
	$(PY) -m pytest -q

data:            ## regenerate the fictional sample exports (deterministic)
	$(PY) scripts/generate_sample_data.py

clean:
	rm -rf out
