"""Compare aggregate measurements, never conversation contents. No network access."""
import json, sys, math
FIELDS=('turns','input_tokens','output_tokens','cost_usd','memory_reads','memory_writes','memory_bytes_written','audio_upload_bytes')
def compare(before,after):
    for row in (before,after):
        if any(type(row.get(k)) not in (int,float) or not math.isfinite(row[k]) or row[k]<0 for k in FIELDS):
            raise ValueError('missing or invalid aggregate metric')
        if row['turns']<=0: raise ValueError('no measured turns')
    if before['turns']!=after['turns']: raise ValueError('use matched turn counts')
    return {'reduction_pct':{k:round(100*(1-after[k]/before[k]),2) if before[k] else None for k in FIELDS[1:]},'zero_remote_memory_and_audio_observed':all(after[k]==0 for k in ('memory_reads','memory_writes','memory_bytes_written','audio_upload_bytes'))}
if __name__=='__main__':
    with open(sys.argv[1]) as f: data=json.load(f)
    print(json.dumps(compare(data['before'],data['after']),indent=2))
